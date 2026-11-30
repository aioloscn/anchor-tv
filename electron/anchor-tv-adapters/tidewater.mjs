import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const tidewaterRoot = process.env.TIDEWATER_ROOT?.trim()
	|| resolve( projectRoot, '..', 'tidewater' );
const controlFile = resolve( tidewaterRoot, 'data', 'anchor-tv-control.json' );

async function readControl() {

	const value = JSON.parse( await readFile( controlFile, 'utf8' ) );
	const port = Number( value.port );
	const token = typeof value.token === 'string' ? value.token : '';
	if ( ! Number.isInteger( port ) || port < 1 || port > 65535 || ! token ) {
		throw new Error( 'Tidewater bridge control file is invalid' );
	}
	return { port, token };

}

export default {
	id: 'tidewater',
	displayName: 'Tidewater',
	defaultEnabled: true,

	async onFullscreenChanged( event ) {

		const { port, token } = await readControl();
		const response = await fetch( `http://127.0.0.1:${ port }/api/anchor-tv/fullscreen`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-Anchor-Tv-Token': token,
			},
			body: JSON.stringify( {
				active: event.active,
				eventId: event.eventId,
				occurredAtMs: event.occurredAtMs,
			} ),
			signal: AbortSignal.timeout( 1500 ),
		} );
		if ( ! response.ok ) throw new Error( `Tidewater bridge HTTP ${ response.status }` );

	},
};
