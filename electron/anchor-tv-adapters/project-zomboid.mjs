import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const bridgeDirectory = process.env.PZ_ANCHOR_TV_BRIDGE_DIR?.trim()
	|| join( homedir(), 'Zomboid', 'Lua' );
const stateFile = join( bridgeDirectory, 'PZAnchorBridge_state.txt' );
const commandFile = join( bridgeDirectory, 'PZAnchorTV_pause_cmd.txt' );
const ackFile = join( bridgeDirectory, 'PZAnchorTV_pause_ack.txt' );

async function bridgeIsFresh() {

	const info = await stat( stateFile );
	if ( Date.now() - info.mtimeMs > 15000 ) return false;
	const lines = ( await readFile( stateFile, 'utf8' ) ).trim().split( /\r?\n/ );
	const state = lines.at( -1 )?.split( '|' ) || [];
	return state[ 3 ] === 'true';

}

async function waitForAck( nonce, timeoutMs = 1800 ) {

	const deadline = Date.now() + timeoutMs;
	while ( Date.now() < deadline ) {

		try {

			const lines = ( await readFile( ackFile, 'utf8' ) ).trim().split( /\r?\n/ );
			for ( let index = lines.length - 1; index >= 0; index -- ) {

				const [ status, ackNonce, detail ] = lines[ index ].split( '|' );
				if ( ackNonce === nonce ) {
					if ( status !== 'OK' ) throw new Error( detail || 'PZ pause rejected' );
					return detail || 'ok';
				}

			}

		} catch ( error ) {

			if ( error?.code !== 'ENOENT' ) throw error;

		}
		await new Promise( resolve => setTimeout( resolve, 50 ) );

	}
	throw new Error( 'PZ pause bridge did not acknowledge' );

}

export default {
	id: 'project-zomboid',
	displayName: '僵尸毁灭工程',
	defaultEnabled: true,

	async onFullscreenChanged( event ) {

		if ( ! await bridgeIsFresh() ) throw new Error( 'Project Zomboid is not running' );
		const nonce = String( event.eventId ).replace( /[^0-9A-Za-z_-]/g, '' ).slice( 0, 80 );
		const value = `${ event.occurredAtMs }|${ nonce }|${ event.active ? 'true' : 'false' }\n`;
		const temporary = `${ commandFile }.tmp`;
		await writeFile( temporary, value, 'ascii' );
		await rename( temporary, commandFile );
		return waitForAck( nonce );

	},
};
