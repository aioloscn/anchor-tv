import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { normalizeBilibiliConfig } from '../src/ui/BilibiliConfig.js';

const API_PATH = '/api/anchor-tv/local-media';
const VIDEO_MIME_TYPES = new Map( [
	[ '.mp4', 'video/mp4' ],
	[ '.webm', 'video/webm' ],
] );

function comparablePath( filePath ) {

	const resolved = resolve( filePath );
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;

}

function parseRange( header, size ) {

	const match = String( header || '' ).match( /^bytes=(\d*)-(\d*)$/ );
	if ( ! match || match[ 1 ] === '' && match[ 2 ] === '' ) return null;
	if ( size <= 0 ) return null;
	let start;
	let end;
	if ( match[ 1 ] === '' ) {

		const suffix = Number( match[ 2 ] );
		if ( ! Number.isSafeInteger( suffix ) || suffix <= 0 ) return null;
		start = Math.max( 0, size - suffix );
		end = size - 1;

	} else {

		start = Number( match[ 1 ] );
		end = match[ 2 ] === '' ? size - 1 : Number( match[ 2 ] );
		if ( ! Number.isSafeInteger( start ) || ! Number.isSafeInteger( end )
			|| start < 0 || end < start || start >= size ) return null;
		end = Math.min( end, size - 1 );

	}
	return { start, end };

}

async function configuredMediaPath( configPath, requestedPath ) {

	const requested = String( requestedPath || '' ).trim();
	if ( ! requested ) return null;
	let config;
	try {

		config = normalizeBilibiliConfig( JSON.parse( await readFile( configPath, 'utf8' ) ) );

	} catch {

		return null;

	}
	if ( ! config ) return null;
	const configDirectory = dirname( configPath );
	const requestedResolved = resolve( configDirectory, requested );
	if ( ! VIDEO_MIME_TYPES.has( extname( requestedResolved ).toLowerCase() ) ) return null;
	const requestedKey = comparablePath( requestedResolved );
	for ( const source of config.sources ) {

		if ( source.platform !== 'local' ) continue;
		for ( const item of source.items?.length ? source.items : [ source ] ) {

			const candidate = String( item?.path || source.path || '' ).trim();
			if ( ! candidate ) continue;
			const resolvedCandidate = resolve( configDirectory, candidate );
			if ( comparablePath( resolvedCandidate ) !== requestedKey ) continue;
			try {

				const info = await stat( resolvedCandidate );
				return info.isFile() ? resolvedCandidate : null;

			} catch {

				return null;

			}

		}

	}
	return null;

}

function sendText( response, status, text ) {

	response.writeHead( status, {
		'Content-Type': 'text/plain; charset=utf-8',
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
	} );
	response.end( text );

}

async function serveMedia( request, response, configPath ) {

	if ( request.method !== 'GET' && request.method !== 'HEAD' ) {

		sendText( response, 405, 'Method not allowed' );
		return;

	}
	let requestedPath = '';
	try {

		requestedPath = new URL( request.url || '/', 'http://127.0.0.1' ).searchParams.get( 'path' ) || '';

	} catch {}
	const mediaPath = await configuredMediaPath( configPath, requestedPath );
	if ( ! mediaPath ) {

		sendText( response, 404, 'Not found' );
		return;

	}
	let info;
	try {

		info = await stat( mediaPath );

	} catch {

		sendText( response, 404, 'Not found' );
		return;

	}
	const size = info.size;
	const rangeHeader = request.headers.range;
	const range = rangeHeader ? parseRange( rangeHeader, size ) : null;
	if ( rangeHeader && ! range ) {

		response.writeHead( 416, {
			'Content-Range': `bytes */${ size }`,
			'Accept-Ranges': 'bytes',
			'Cache-Control': 'no-store',
		} );
		response.end();
		return;

	}
	const start = range?.start ?? 0;
	const end = range?.end ?? Math.max( 0, size - 1 );
	const length = size === 0 ? 0 : end - start + 1;
	response.writeHead( range ? 206 : 200, {
		'Content-Type': VIDEO_MIME_TYPES.get( extname( mediaPath ).toLowerCase() ) || 'application/octet-stream',
		'Content-Length': length,
		'Accept-Ranges': 'bytes',
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
		...( range ? { 'Content-Range': `bytes ${ start }-${ end }/${ size }` } : {} ),
	} );
	if ( request.method === 'HEAD' || length === 0 ) {

		response.end();
		return;

	}
	const stream = createReadStream( mediaPath, { start, end } );
	stream.on( 'error', error => response.destroy( error ) );
	response.on( 'close', () => stream.destroy() );
	stream.pipe( response );

}

export function anchorTvLocalMediaPlugin( {
	configPath = resolve( process.cwd(), 'config/bilibili-videos.json' ),
} = {} ) {

	function attach( server ) {

		server.middlewares.use( ( request, response, next ) => {

			const pathname = request.url?.split( '?' )[ 0 ];
			if ( pathname !== API_PATH ) {

				next();
				return;

			}
			void serveMedia( request, response, configPath ).catch( error => {

				console.warn( `[anchor-tv-local-media] ${ error?.message || String( error ) }` );
				if ( ! response.headersSent ) sendText( response, 500, 'Local media unavailable' );
				else response.destroy();

			} );

		} );

	}

	return {
		name: 'anchor-tv-local-media',
		configureServer: attach,
		configurePreviewServer: attach,
	};

}
