import { normalizeBilibiliConfig } from './BilibiliConfig.js';

const CONFIG_ENDPOINT = '/api/bilibili/config';
const CONFIG_EVENTS_ENDPOINT = '/api/bilibili/config/events';

export async function loadBilibiliConfig( fetchImpl = globalThis.fetch ) {

	if ( typeof fetchImpl !== 'function' ) throw new Error( 'Bilibili config fetch is unavailable' );
	const response = await fetchImpl( CONFIG_ENDPOINT, {
		cache: 'no-store',
		headers: { Accept: 'application/json' },
		signal: AbortSignal.timeout?.( 4000 ),
	} );
	if ( ! response.ok ) throw new Error( `Bilibili config HTTP ${ response.status }` );
	const config = normalizeBilibiliConfig( await response.json() );
	if ( ! config ) throw new Error( 'Bilibili config is invalid' );
	return config;

}

// The server watches the JSON file and sends only validated replacements over this one stream.
export function subscribeBilibiliConfig( onConfig, onError = null ) {

	if ( typeof EventSource !== 'function' ) return () => {};
	const events = new EventSource( CONFIG_EVENTS_ENDPOINT );
	const receive = event => {

		try {

			const config = normalizeBilibiliConfig( JSON.parse( event.data ) );
			if ( config ) onConfig( config );
			else onError?.( new Error( 'Bilibili config update is invalid' ) );

		} catch ( error ) {

			onError?.( error );

		}

	};
	events.addEventListener( 'config', receive );
	return () => {

		events.removeEventListener( 'config', receive );
		events.close();

	};

}
