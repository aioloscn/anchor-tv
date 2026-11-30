import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { normalizeBilibiliConfig } from '../src/ui/BilibiliConfig.js';

const API_PATH = '/api/bilibili/config';
const EVENT_PATH = '/api/bilibili/config/events';

export function bilibiliConfigPlugin( {
	configPath = resolve( process.cwd(), 'config/bilibili-videos.json' ),
} = {} ) {

	const clients = new Set();
	let watcher = null;
	let timer = null;
	let revision = 0;

	async function readConfig() {

		const raw = await readFile( configPath, 'utf8' );
		const config = normalizeBilibiliConfig( JSON.parse( raw ) );
		if ( ! config ) throw new Error( 'Bilibili config is invalid' );
		return config;

	}

	function sendEvent( response, config ) {

		response.write( `event: config\ndata: ${ JSON.stringify( config ) }\n\n` );
		response.flush?.();

	}

	async function broadcast() {

		revision ++;
		if ( clients.size === 0 ) return;
		try {

			const config = await readConfig();
			for ( const response of clients ) sendEvent( response, config );

		} catch ( error ) {

			console.warn( `[bilibili-config] ${ error.message }` );

		}

	}

	function scheduleBroadcast() {

		clearTimeout( timer );
		timer = setTimeout( () => void broadcast(), 180 );

	}

	function attach( server ) {

		server.middlewares.use( async ( request, response, next ) => {

			const pathname = request.url?.split( '?' )[ 0 ];
			if ( pathname !== EVENT_PATH && pathname !== API_PATH ) {

				next();
				return;

			}
			if ( pathname === EVENT_PATH ) {

				response.writeHead( 200, {
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'no-cache, no-transform',
					Connection: 'keep-alive',
					'X-Accel-Buffering': 'no',
				} );
				response.socket?.setNoDelay?.( true );
				response.write( ': connected\n\n' );
				try {

					const config = await readConfig();
					clients.add( response );
					sendEvent( response, config );

				} catch ( error ) {

					response.end( `event: error\ndata: ${ JSON.stringify( { error: error.message } ) }\n\n` );

				}
				response.on( 'close', () => clients.delete( response ) );
				return;

			}

			try {

				const config = await readConfig();
				response.statusCode = 200;
				response.setHeader( 'Content-Type', 'application/json; charset=utf-8' );
				response.setHeader( 'Cache-Control', 'no-store' );
				response.end( JSON.stringify( config ) );

			} catch ( error ) {

				response.statusCode = 422;
				response.setHeader( 'Content-Type', 'application/json; charset=utf-8' );
				response.setHeader( 'Cache-Control', 'no-store' );
				response.end( JSON.stringify( { error: error.message, revision } ) );

			}

		} );
		if ( ! watcher ) {

			watcher = watch( dirname( configPath ), { persistent: false }, ( _event, filename ) => {

				if ( ! filename || basename( filename ) === basename( configPath ) ) scheduleBroadcast();

			} );
			watcher.on( 'error', error => console.warn( `[bilibili-config] watch: ${ error.message }` ) );

		}
		server.httpServer?.once( 'close', () => {

			watcher?.close();
			watcher = null;
			clearTimeout( timer );
			for ( const response of clients ) response.end();
			clients.clear();

		} );

	}

	return {
		name: 'tidewater-bilibili-config',
		configureServer: attach,
		configurePreviewServer: attach,
	};

}
