import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnchorTvAdapterHost } from '../electron/anchor-tv-adapter-host.mjs';
import { AnchorTvSnapshotServer } from '../electron/anchor-tv-snapshot-server.mjs';
import { AnchorTvWindowStateStore } from '../electron/anchor-tv-window-state.mjs';
import { configuredVolumePercent, normalizeBilibiliConfig } from '../src/ui/BilibiliConfig.js';
import {
	bilibiliQualityFromDimensions,
	bilibiliQualityLabelFromDimensions,
	bilibiliQualityLabelFromQuality,
	bilibiliResolvedQuality,
	bilibiliVideoDisplayTitle,
	bilibiliVideoPlaylist,
	configuredCurtain,
	configuredKeywords,
	curtainClipPath,
	curtainHasMasks,
	effectiveVideoVolume,
	groupBilibiliVideoPlaylist,
	resolvePlaylistQuery,
	videoSourceKey,
} from '../src/ui/BilibiliWindow.js';

const catalog = normalizeBilibiliConfig( {
	version: 1,
	sources: [
		{ id: 'visible', title: 'Visible', url: 'https://www.bilibili.com/video/BV1xx411c7mD' },
		{ id: 'hidden-source', title: 'Hidden source', url: 'https://www.bilibili.com/video/BV1yy411c7mD', display: false },
		{
			id: 'mixed',
			title: 'Mixed',
			url: 'https://www.bilibili.com/video/BV1zz411c7mD',
			items: [
				{ page: 1, title: 'Visible part' },
				{ page: 2, title: 'Hidden part', display: false },
			],
		},
	],
} );
assert.ok( catalog, 'display flags are accepted in the video catalog' );
assert.deepEqual(
	bilibiliVideoPlaylist( catalog.sources ).map( entry => entry.title ),
	[ 'Visible', 'Visible part' ],
	'display false removes sources and items without flattening cross-source playback navigation',
);
const groupedCatalog = groupBilibiliVideoPlaylist( bilibiliVideoPlaylist( catalog.sources ) );
assert.deepEqual( groupedCatalog.map( group => [ group.title, group.collection ] ), [
	[ 'Visible', false ],
	[ 'Mixed', true ],
], 'explicit item collections are grouped only in the picker' );
assert.deepEqual( groupedCatalog[ 1 ].entries.map( entry => entry.title ), [ 'Visible part' ],
	'playable entries stay inside the collection group with their original item index' );
assert.equal( bilibiliVideoDisplayTitle( '行尸走肉', 'S1E1' ), '行尸走肉S1E1',
	'collection and item titles are concatenated for the player label' );
assert.equal( bilibiliVideoDisplayTitle( '少年包青天', '第1集' ), '少年包青天第1集',
	'collection title and localized episode title are concatenated for the player label' );
const controlPlaylist = [
	{
		title: '树大招风',
		keywords: [ '港片' ],
		source: { title: '树大招风', grouped: false },
	},
	{
		title: '修复版',
		keywords: [],
		source: { title: '树大招风', grouped: true },
	},
	{
		title: '跟踪',
		keywords: [ '杜琪峰' ],
		source: { title: '跟踪', grouped: false },
	},
];
assert.equal( resolvePlaylistQuery( controlPlaylist, '跟踪' ).index, 2 );
assert.equal( resolvePlaylistQuery( controlPlaylist, '杜琪峰' ).index, 2 );
assert.equal( resolvePlaylistQuery( controlPlaylist, '修复版' ).index, 1 );
assert.deepEqual(
	resolvePlaylistQuery( controlPlaylist, '树大招风' ).candidates.map( entry => entry.title ),
	[ '树大招风' ],
	'one exact title outranks a grouped title that only contains the same words',
);
assert.equal( resolvePlaylistQuery( controlPlaylist, '不存在的电影' ).status, 'NOT_FOUND' );
assert.equal( resolvePlaylistQuery( [
	...controlPlaylist,
	{
		title: '跟踪',
		keywords: [],
		source: { title: '另一个来源', grouped: false },
	},
], '跟踪' ).status, 'AMBIGUOUS' );
const untitledCatalog = normalizeBilibiliConfig( {
	version: 1,
	sources: [
		{
			url: 'https://www.bilibili.com/video/BV1EZM96kEoa',
			items: [
				{ page: 2, title: '枪火', sort: 2 },
				{ page: 16, title: '意外', sort: 3 },
			],
		},
	],
} );
assert.ok( untitledCatalog, 'collections may omit an outer title when every item has a title' );
const untitledGroups = groupBilibiliVideoPlaylist( bilibiliVideoPlaylist( untitledCatalog.sources ) );
assert.equal( untitledGroups[ 0 ]?.title, '枪火、意外',
	'untitled collection headings use every visible item title' );
assert.deepEqual( untitledGroups[ 0 ]?.entries.map( entry => entry.title ), [ '枪火', '意外' ],
	'collection entries keep their individual titles' );
const longUntitledCatalog = normalizeBilibiliConfig( {
	version: 1,
	sources: [
		{
			url: 'https://www.bilibili.com/video/BV1LONGTITLE',
			items: [
				{ page: 1, title: '第一集' },
				{ page: 2, title: '第二集' },
				{ page: 3, title: '第三集' },
				{ page: 4, title: '第四集' },
			],
		},
	],
} );
const longUntitledGroup = groupBilibiliVideoPlaylist(
	bilibiliVideoPlaylist( longUntitledCatalog.sources ),
)[ 0 ];
assert.equal( longUntitledGroup?.title, '第一集、第二集…',
	'untitled collection headings keep complete item titles and add an ellipsis' );
assert.equal( Array.from( longUntitledGroup?.title || '' ).length, 8,
	'untitled collection headings never exceed ten characters' );
assert.equal( bilibiliVideoDisplayTitle( '少年包青天', '少年包青天 EP01' ), '少年包青天 EP01',
	'avoid duplicating an item title that already contains the collection title' );
assert.equal( normalizeBilibiliConfig( {
	version: 1,
	sources: [ { title: 'Invalid', url: 'https://www.bilibili.com/video/BV1xx411c7mD', display: 'false' } ],
} ), null, 'display must be a boolean when present' );
assert.equal( bilibiliQualityLabelFromQuality( 80 ), '1080P' );
assert.equal( bilibiliQualityFromDimensions( 1920, 1040 ), 80,
	'cinematic 1080P frames are classified by width instead of their cropped height' );
assert.equal( bilibiliQualityLabelFromDimensions( 1920, 1040 ), '1080P' );
assert.equal( bilibiliQualityFromDimensions( 1280, 720 ), 64 );
assert.equal( bilibiliResolvedQuality( null, 80, 0, 0, 80 ), 80,
	'null player quality falls back to the active menu qn' );
assert.equal( bilibiliResolvedQuality( null, null, 1920, 1040, 80 ), 80,
	'missing qn fields fall back to dimensions instead of Number(null) = 0' );

const volumeCatalog = normalizeBilibiliConfig( {
	version: 1,
	volume: 80,
	sources: [
		{
			title: 'Inherited volume',
			url: 'https://www.bilibili.com/video/BV1VOLUME01',
			sort: 10,
		},
		{
			title: 'Source volume',
			url: 'https://www.bilibili.com/video/BV1VOLUME02',
			volume: 60,
			sort: 20,
		},
		{
			title: 'Item volume',
			url: 'https://www.bilibili.com/video/BV1VOLUME03',
			items: [
				{ page: 1, title: 'Inherited', sort: 30 },
				{ page: 2, title: 'Silent', sort: 31, volume: 0 },
				{ page: 3, title: 'Clamped', sort: 32, volume: 140 },
			],
		},
	],
} );
assert.ok( volumeCatalog, 'volume percentages are accepted at catalog, source and item levels' );
assert.deepEqual(
	bilibiliVideoPlaylist( volumeCatalog.sources ).map( entry => entry.volumePercent ),
	[ 80, 60, 80, 0, 100 ],
	'item volume overrides source volume, which overrides the catalog default',
);
assert.equal( configuredVolumePercent( 'invalid', 100 ), 100 );
assert.equal( effectiveVideoVolume( 1, 80 ), 0.8 );
assert.equal( effectiveVideoVolume( 0.9, 80 ), 0.72 );
assert.equal( effectiveVideoVolume( 0.9, 80, true ), 0 );

const platformCatalog = normalizeBilibiliConfig( {
	version: 1,
	sources: [
		{
			id: 'bilibili-default',
			title: 'Bilibili default',
			url: 'https://www.bilibili.com/video/BV1xx411c7mD',
			sort: 10,
			keywords: [ '共享关键词', '共享关键词' ],
			curtain: { top: 10, bottom: 2.5 },
		},
		{
			id: 'local-collection',
			title: 'Local collection',
			platform: 'local',
			sort: 20,
			keywords: [ '共享关键词' ],
			curtain: { top: 4 },
			items: [
				{
					title: 'Local part 1',
					path: 'D:\\Videos\\part-1.mp4',
					keywords: [ '续集', '修复版' ],
					curtain: { bottomLeft: { width: 8, height: 8 } },
				},
				{ title: 'Local part 2', path: 'D:\\Videos\\part-2.webm' },
			],
		},
	],
} );
assert.ok( platformCatalog, 'local sources are accepted without changing Bilibili compatibility' );
assert.deepEqual( platformCatalog.sources.map( source => source.platform ), [ 'bilibili', 'local' ],
	'omitted platform defaults to Bilibili' );
const platformEntries = bilibiliVideoPlaylist( platformCatalog.sources );
assert.deepEqual( platformEntries.map( entry => entry.platform ), [ 'bilibili', 'local', 'local' ] );
assert.equal( platformEntries[ 1 ].localPath, 'D:\\Videos\\part-1.mp4' );
assert.equal( platformEntries[ 2 ].localPath, 'D:\\Videos\\part-2.webm' );
assert.deepEqual( platformEntries[ 0 ].keywords, [ '共享关键词' ] );
assert.deepEqual( platformEntries[ 1 ].keywords, [ '续集', '修复版' ] );
assert.deepEqual( platformEntries[ 2 ].keywords, [ '共享关键词' ] );
assert.equal( platformEntries[ 1 ].curtain.bottomLeft.width, 8 );
assert.equal( platformEntries[ 2 ].curtain.top, 4 );
assert.equal( videoSourceKey( platformEntries[ 1 ].source ), 'local-collection' );
assert.equal( normalizeBilibiliConfig( {
	version: 1,
	sources: [ { title: 'Broken local', platform: 'local', items: [ { title: 'Missing path' } ] } ],
} ), null, 'local collections require a configured filesystem path' );
const persistedConfig = normalizeBilibiliConfig( JSON.parse(
	await readFile( new URL( '../config/bilibili-videos.json', import.meta.url ), 'utf8' ),
) );
const persistedLocal = persistedConfig?.sources.find( ( source ) => source.platform === 'local' );
assert.equal( persistedLocal?.items?.length, 40, 'the configured local collection should contain all 40 episodes' );
assert.equal( persistedLocal.items[ 0 ].title, '第1集' );
assert.equal( persistedLocal.items[ 39 ].title, '第40集' );
assert.match( persistedLocal.items[ 0 ].path, /第1集\.mp4$/ );
assert.equal( persistedLocal.items[ 0 ].start, '0:02:00' );
assert.equal( persistedLocal.items[ 0 ].end, '0:44:21' );
const persistedLocalEntries = bilibiliVideoPlaylist( persistedConfig.sources )
	.filter( ( entry ) => entry.platform === 'local' );
assert.equal( persistedLocalEntries.length, 40 );
assert.ok( persistedLocalEntries.every( ( entry ) => entry.localPath?.endsWith( '.mp4' ) ) );
const persistedWalkingDead = persistedConfig.sources.find( ( source ) => source.title === '行尸走肉' );
assert.equal( persistedWalkingDead?.url, 'https://www.bilibili.com/video/BV1qraW65ECz' );
assert.equal( persistedWalkingDead?.items?.length, 177, 'all 177 Bilibili parts are stored in the collection config' );
assert.equal( persistedWalkingDead?.display, false, 'the configured hidden collection stays out of playback navigation' );
const visibleWalkingDead = { ...persistedWalkingDead, display: true };
const persistedWalkingDeadGroup = groupBilibiliVideoPlaylist( bilibiliVideoPlaylist( [ visibleWalkingDead ] ) )
	.find( ( group ) => group.source === visibleWalkingDead );
assert.equal( persistedWalkingDeadGroup?.collection, true );
assert.equal( persistedWalkingDeadGroup?.entries.length, 177 );
assert.equal( persistedWalkingDeadGroup?.entries[ 0 ]?.title, 'S1E1' );
assert.equal( persistedWalkingDeadGroup?.entries[ 176 ]?.title, 'S11E24' );
assert.equal( bilibiliVideoDisplayTitle(
	persistedWalkingDeadGroup?.title || '',
	persistedWalkingDeadGroup?.entries[ 0 ]?.title || '',
), '行尸走肉S1E1' );
assert.deepEqual( configuredKeywords( '同名电影, 1992，修复版；同名电影' ), [ '同名电影', '1992', '修复版' ] );
assert.equal( curtainHasMasks( configuredCurtain() ), false, 'unconfigured videos have no default curtain' );
assert.equal( curtainHasMasks( { top: 10 } ), true );
assert.equal( curtainHasMasks( { bottomLeft: { width: 8, height: 8 } } ), true );
assert.equal( curtainHasMasks( { top: 0, bottomLeft: { width: 8, height: 0 } } ), false );
assert.equal( curtainClipPath( {
	top: 10,
	bottom: 5,
	bottomLeft: { width: 8, height: 8 },
} ), 'polygon(0% 10%, 100% 10%, 100% 95%, 8% 95%, 8% 87%, 0% 87%)' );
const persistedBoundary = bilibiliVideoPlaylist( persistedConfig.sources );
const lastBilibiliIndex = persistedBoundary.findLastIndex( entry => entry.platform === 'bilibili' );
assert.equal( persistedBoundary[ lastBilibiliIndex ].platform, 'bilibili' );
assert.equal( persistedBoundary[ lastBilibiliIndex + 1 ].platform, 'local',
	'previous and next navigation crosses from the last visible Bilibili entry into the local collection' );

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
			keywords: [ '港片', '跟踪', ' 港片 ', '杜琪峰' ],
			progressSeconds: 125,
			durationSeconds: 9000,
			playing: true,
		},
	} );
	const snapshot = await fetch( `${ server.url }/api/tv/snapshot` ).then( response => response.json() );
	assert.equal( snapshot.sourceId, 'anchor-tv' );
	assert.equal( snapshot.sessionId, 'tv-test-session' );
	assert.equal( snapshot.video.title, '跟踪 枪火' );
	assert.deepEqual( snapshot.video.keywords, [ '港片', '跟踪', '杜琪峰' ] );
	assert.equal( snapshot.video.progressSeconds, 125 );
	assert.equal( snapshot.freshUntilMs, now + 15000 );

	server.update( { visible: true, mini: false, fullscreen: false, video: null } );
	const closed = await fetch( `${ server.url }/api/tv/snapshot` ).then( response => response.json() );
	assert.equal( closed.video, null, 'closing TV explicitly clears current video facts' );

} finally {

	await server.close();

}

const controlCommands = [];
const controlServer = new AnchorTvSnapshotServer( {
	port: 0,
	sessionId: 'tv-control-session',
	controlToken: 'tv-token',
	onCommand: async command => {

		controlCommands.push( command );
		return {
			ok: command.action === 'NEXT',
			status: command.action === 'NEXT' ? 'APPLIED' : 'REJECTED',
			action: command.action,
		};

	},
} );
await controlServer.start();
try {

	const unauthorized = await fetch( `${ controlServer.url }/api/tv/control`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify( { action: 'NEXT' } ),
	} );
	assert.equal( unauthorized.status, 401 );
	const response = await fetch( `${ controlServer.url }/api/tv/control`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'X-Anchor-Control-Token': 'tv-token',
		},
		body: JSON.stringify( { action: 'NEXT', requestId: 'speech-1' } ),
	} );
	assert.equal( response.status, 200 );
	assert.deepEqual( await response.json(), {
		ok: true,
		status: 'APPLIED',
		action: 'NEXT',
	} );
	assert.deepEqual( controlCommands, [ { action: 'NEXT', requestId: 'speech-1' } ] );

} finally {

	await controlServer.close();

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

console.log( 'Anchor TV passed: Bilibili and local video catalogs, inherited keywords and curtains, localized clip paths, cinematic quality mapping, keyword snapshots, explicit close, window position/size persistence with legacy compatibility, adapter failure isolation and removable adapter discovery.' );
