import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnchorTvAdapterHost } from '../electron/anchor-tv-adapter-host.mjs';
import { AnchorTvSnapshotServer } from '../electron/anchor-tv-snapshot-server.mjs';
import { AnchorTvWindowStateStore } from '../electron/anchor-tv-window-state.mjs';

const now = 1_800_000_000_000;
const server = new AnchorTvSnapshotServer( {
	port: 0,
	sessionId: 'tv-test-session',
	now: () => now,
} );
await server.start();
try {

	const health = await fetch( `${ server.url }/api/tv/health` ).then( response => response.json() );
	assert.equal( health.ok, true );
	assert.equal( health.hasVideo, false );

	server.update( {
		visible: true,
		mini: false,
		fullscreen: false,
		video: {
			title: ' 跟踪\n枪火 ',
			progressSeconds: 125,
			durationSeconds: 9000,
			playing: true,
		},
	} );
	const snapshot = await fetch( `${ server.url }/api/tv/snapshot` ).then( response => response.json() );
	assert.equal( snapshot.sourceId, 'anchor-tv' );
	assert.equal( snapshot.sessionId, 'tv-test-session' );
	assert.equal( snapshot.video.title, '跟踪 枪火' );
	assert.equal( snapshot.video.progressSeconds, 125 );
	assert.equal( snapshot.freshUntilMs, now + 15000 );

	server.update( { visible: true, mini: false, fullscreen: false, video: null } );
	const closed = await fetch( `${ server.url }/api/tv/snapshot` ).then( response => response.json() );
	assert.equal( closed.video, null, 'closing TV explicitly clears current video facts' );

} finally {

	await server.close();

}

const root = await mkdtemp( join( tmpdir(), 'anchor-tv-adapters-' ) );
try {

	const windowStateFile = join( root, 'window-state.json' );
	const windowState = new AnchorTvWindowStateStore( windowStateFile );
	assert.equal( await windowState.load(), null );
	await windowState.save( { x: - 120, y: 640, width: 1554, height: 904 } );
	await windowState.flush();
	assert.deepEqual( await windowState.load(), { x: - 120, y: 640, width: 1554, height: 904 },
		'multi-monitor negative coordinates and expanded size survive a restart' );
	await writeFile( windowStateFile, JSON.stringify( {
		version: 1,
		mini: { x: 80, y: 90 },
	} ), 'utf8' );
	assert.deepEqual( await windowState.load(), { x: 80, y: 90 },
		'legacy position-only state remains readable' );
	await writeFile( windowStateFile, '{broken', 'utf8' );
	assert.equal( await windowState.load(), null, 'invalid saved window state is ignored' );

	const adapters = join( root, 'adapters' );
	const settings = join( root, 'settings.json' );
	await mkdir( adapters );
	await writeFile( join( adapters, 'healthy.mjs' ), `
		export default {
			id: 'healthy',
			displayName: 'Healthy',
			defaultEnabled: true,
			onFullscreenChanged( event ) { globalThis.__anchorTvHealthyEvents = ( globalThis.__anchorTvHealthyEvents || 0 ) + ( event.active ? 1 : 0 ); }
		};
	` );
	await writeFile( join( adapters, 'broken.mjs' ), `
		export default {
			id: 'broken',
			displayName: 'Broken',
			defaultEnabled: true,
			onFullscreenChanged() { throw new Error( 'expected adapter failure' ); }
		};
	` );
	const host = new AnchorTvAdapterHost( {
		adapterRoot: adapters,
		settingsFile: settings,
		log: { warn() {}, debug() {} },
	} );
	await host.load();
	assert.deepEqual( host.list().map( value => value.id ), [ 'broken', 'healthy' ] );
	await host.dispatchFullscreen( true );
	assert.equal( globalThis.__anchorTvHealthyEvents, 1 );
	assert.equal( host.list().find( value => value.id === 'healthy' ).status, 'ready' );
	assert.equal( host.list().find( value => value.id === 'broken' ).status, 'unavailable' );

	await host.setEnabled( 'broken', false );
	await host.dispatchFullscreen( true );
	assert.equal( globalThis.__anchorTvHealthyEvents, 2,
		'one failing adapter cannot stop or duplicate another adapter dispatch' );

	await rm( join( adapters, 'broken.mjs' ) );
	const reloaded = new AnchorTvAdapterHost( {
		adapterRoot: adapters,
		settingsFile: settings,
		log: { warn() {}, debug() {} },
	} );
	await reloaded.load();
	assert.deepEqual( reloaded.list().map( value => value.id ), [ 'healthy' ],
		'deleting an adapter file removes only that game integration' );

} finally {

	await rm( root, { recursive: true, force: true } );
	delete globalThis.__anchorTvHealthyEvents;

}

console.log( 'Anchor TV passed: current snapshot, explicit close, window position/size persistence with legacy compatibility, adapter failure isolation and removable adapter discovery.' );
