import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

const SOURCE_ID = 'anchor-tv';
const FRESH_MS = 15000;
const MAX_KEYWORDS = 12;
const MAX_KEYWORD_LENGTH = 40;
const CONTROL_PATH = '/api/tv/control';
const MAX_CONTROL_BODY_BYTES = 16384;

function finiteInteger( value, max ) {

	return Number.isSafeInteger( value ) && value >= 0 && value <= max ? value : null;

}

function normalizeKeywords( value ) {

	const parts = Array.isArray( value )
		? value
		: typeof value === 'string' ? value.split( /[,，;；\n]/ ) : [];
	const seen = new Set();
	const keywords = [];
	for ( const part of parts ) {

		const keyword = typeof part === 'string'
			? part.replace( /[\u0000-\u001f\u007f]+/g, ' ' ).replace( /\s+/g, ' ' ).trim().slice( 0, MAX_KEYWORD_LENGTH )
			: '';
		if ( ! keyword || seen.has( keyword ) ) continue;
		seen.add( keyword );
		keywords.push( keyword );
		if ( keywords.length >= MAX_KEYWORDS ) break;

	}
	return keywords;

}

function normalizeVideo( value ) {

	if ( value === null || value === undefined ) return null;
	if ( typeof value !== 'object' || Array.isArray( value ) ) return null;
	const title = typeof value.title === 'string'
		? value.title.replace( /[\u0000-\u001f\u007f]+/g, ' ' ).replace( /\s+/g, ' ' ).trim().slice( 0, 120 )
		: '';
	if ( ! title ) return null;
	const progressSeconds = finiteInteger( Number( value.progressSeconds ), 7 * 24 * 3600 );
	if ( progressSeconds === null ) return null;
	const duration = value.durationSeconds === null || value.durationSeconds === undefined
		? null : finiteInteger( Number( value.durationSeconds ), 7 * 24 * 3600 );
	return {
		title,
		keywords: normalizeKeywords( value.keywords ),
		progressSeconds,
		durationSeconds: duration,
		playing: Boolean( value.playing ),
	};

}

function authorized( expected, actual ) {

	if ( ! expected || typeof actual !== 'string' ) return false;
	const left = Buffer.from( expected, 'utf8' );
	const right = Buffer.from( actual, 'utf8' );
	return left.length === right.length && timingSafeEqual( left, right );

}

async function readJsonBody( request ) {

	const chunks = [];
	let total = 0;
	for await ( const chunk of request ) {

		total += chunk.length;
		if ( total > MAX_CONTROL_BODY_BYTES ) throw new Error( 'request-too-large' );
		chunks.push( chunk );

	}
	if ( ! chunks.length ) throw new Error( 'empty-body' );
	const parsed = JSON.parse( Buffer.concat( chunks ).toString( 'utf8' ) );
	if ( ! parsed || typeof parsed !== 'object' || Array.isArray( parsed ) ) {

		throw new Error( 'invalid-body' );

	}
	return parsed;

}

export class AnchorTvSnapshotServer {

	constructor( {
		host = '127.0.0.1',
		port = 5193,
		sessionId,
		controlToken = '',
		onCommand = null,
		now = () => Date.now(),
		log = console,
	} = {} ) {

		this.host = host;
		this.port = port;
		this.sessionId = String( sessionId || '' );
		this.controlToken = String( controlToken || '' );
		this.onCommand = typeof onCommand === 'function' ? onCommand : null;
		this.now = now;
		this.log = log;
		this.server = null;
		this.clients = new Set();
		this.revision = 0;
		this.snapshot = null;
		this._lastEventKey = '';

	}

	async start() {

		if ( this.server ) return this.url;
		this.server = createServer( ( request, response ) => {

			void this._handle( request, response );

		} );
		await new Promise( ( resolve, reject ) => {

			this.server.once( 'error', reject );
			this.server.listen( this.port, this.host, resolve );

		} );
		this.port = this.server.address().port;
		return this.url;

	}

	get url() {

		return `http://${ this.host }:${ this.port }`;

	}

	update( payload ) {

		const now = this.now();
		const video = normalizeVideo( payload?.video );
		const eventKey = JSON.stringify( {
			title: video?.title || '',
			keywords: video?.keywords || [],
			mini: Boolean( payload?.mini ),
			fullscreen: Boolean( payload?.fullscreen ),
			playing: Boolean( video?.playing ),
		} );
		this.revision ++;
		this.snapshot = {
			schemaVersion: 1,
			sourceId: SOURCE_ID,
			sessionId: this.sessionId,
			revision: this.revision,
			observedAtMs: now,
			freshUntilMs: now + FRESH_MS,
			visible: Boolean( payload?.visible ),
			mini: Boolean( payload?.mini ),
			fullscreen: Boolean( payload?.fullscreen ),
			video,
		};
		if ( eventKey !== this._lastEventKey ) {

			this._lastEventKey = eventKey;
			this._broadcast( 'snapshot', this.snapshot );

		}
		return this.snapshot;

	}

	current() {

		if ( ! this.snapshot ) {
			return {
				schemaVersion: 1,
				sourceId: SOURCE_ID,
				sessionId: this.sessionId,
				revision: 0,
				observedAtMs: this.now(),
				freshUntilMs: this.now() + FRESH_MS,
				visible: false,
				mini: true,
				fullscreen: false,
				video: null,
			};
		}
		return this.snapshot;

	}

	async close() {

		for ( const response of this.clients ) response.end();
		this.clients.clear();
		const server = this.server;
		this.server = null;
		if ( ! server ) return;
		await new Promise( resolve => server.close( () => resolve() ) );

	}

	async _handle( request, response ) {

		let url;
		try {

			url = new URL( request.url || '/', this.url );

		} catch {

			this._reply( response, 400, { error: 'invalid-url' } );
			return;

		}
		if ( request.method === 'POST' && url.pathname === CONTROL_PATH ) {

			if ( ! authorized( this.controlToken,
				request.headers[ 'x-anchor-control-token' ] ) ) {

				this._reply( response, 401, { ok: false, error: 'unauthorized' } );
				return;

			}
			if ( ! this.onCommand ) {

				this._reply( response, 503, { ok: false, error: 'control-unavailable' } );
				return;

			}
			try {

				const command = await readJsonBody( request );
				const result = await this.onCommand( command );
				this._reply( response, result?.ok === false ? 409 : 200,
					result && typeof result === 'object' ? result : {
						ok: false,
						error: 'invalid-control-result',
					} );

			} catch ( error ) {

				this._reply( response, 400, {
					ok: false,
					error: error?.message || 'invalid-command',
				} );

			}
			return;

		}
		if ( request.method !== 'GET' ) {

			this._reply( response, 405, { error: 'method-not-allowed' } );
			return;

		}
		if ( url.pathname === '/api/tv/health' ) {

			const snapshot = this.current();
			this._reply( response, 200, {
				ok: true,
				sourceId: SOURCE_ID,
				sessionId: this.sessionId,
				revision: snapshot.revision,
				hasVideo: Boolean( snapshot.video ),
			} );
			return;

		}
		if ( url.pathname === '/api/tv/snapshot' ) {

			this._reply( response, 200, this.current() );
			return;

		}
		if ( url.pathname === '/api/tv/events' ) {

			this._openEvents( request, response );
			return;

		}
		this._reply( response, 404, { error: 'not-found' } );

	}

	_reply( response, status, body ) {

		response.writeHead( status, {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff',
		} );
		response.end( JSON.stringify( body ) );

	}

	_openEvents( request, response ) {

		response.writeHead( 200, {
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no',
		} );
		response.write( ': connected\n\n' );
		this.clients.add( response );
		this._sendEvent( response, 'snapshot', this.current() );
		const heartbeat = setInterval( () => response.write( ': heartbeat\n\n' ), 15000 );
		const cleanup = () => {

			clearInterval( heartbeat );
			this.clients.delete( response );

		};
		request.once( 'close', cleanup );
		response.once( 'close', cleanup );

	}

	_broadcast( event, data ) {

		for ( const response of this.clients ) this._sendEvent( response, event, data );

	}

	_sendEvent( response, event, data ) {

		try {

			response.write( `event: ${ event }\ndata: ${ JSON.stringify( data ) }\n\n` );

		} catch ( error ) {

			this.log.debug?.( 'Anchor TV SSE client write failed', error );
			this.clients.delete( response );

		}

	}

}
