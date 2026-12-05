import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnchorTvAdapterHost } from '../electron/anchor-tv-adapter-host.mjs';
import { AnchorTvSnapshotServer } from '../electron/anchor-tv-snapshot-server.mjs';
import { AnchorTvWindowStateStore } from '../electron/anchor-tv-window-state.mjs';
import { normalizeBilibiliConfig, youtubePlaylistId, youtubeVideoId } from '../src/ui/BilibiliConfig.js';
import {
	bilibiliQualityFromDimensions,
	bilibiliQualityLabelFromDimensions,
	bilibiliQualityLabelFromQuality,
	bilibiliResolvedQuality,
	bilibiliVideoDisplayTitle,
	bilibiliVideoPlaylist,
	groupBilibiliVideoPlaylist,
	videoSourceKey,
	youtubeEmbedUrl,
} from '../src/ui/BilibiliWindow.js';
import { createYouTubePlaylistMiddleware, fetchYouTubePlaylist } from '../tools/youtube-playlist.mjs';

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

const platformCatalog = normalizeBilibiliConfig( {
	version: 1,
	sources: [
		{ id: 'bilibili-default', title: 'Bilibili default', url: 'https://www.bilibili.com/video/BV1xx411c7mD' },
		{
			id: 'youtube-playlist',
			title: 'YouTube playlist',
			platform: 'youtube',
			url: 'https://www.youtube.com/playlist?list=PLvpAVnYN4lb37mfTV29H3T--lQ3uNUG-F',
		},
	],
} );
assert.ok( platformCatalog, 'YouTube sources are accepted without changing Bilibili compatibility' );
assert.deepEqual( platformCatalog.sources.map( source => source.platform ), [ 'bilibili', 'youtube' ],
	'omitted platform defaults to Bilibili' );
const platformEntries = bilibiliVideoPlaylist( platformCatalog.sources );
assert.deepEqual( platformEntries.map( entry => entry.platform ), [ 'bilibili', 'youtube' ] );
assert.equal( platformEntries[ 1 ].playlistId, 'PLvpAVnYN4lb37mfTV29H3T--lQ3uNUG-F' );
assert.equal( videoSourceKey( {
	id: 'generated-playlist-id',
	url: 'https://www.youtube.com/playlist?list=PLvpAVnYN4lb37mfTV29H3T--lQ3uNUG-F',
} ), 'https://www.youtube.com/playlist?list=PLvpAVnYN4lb37mfTV29H3T--lQ3uNUG-F' );
const persistedConfig = normalizeBilibiliConfig( JSON.parse(
	await readFile( new URL( '../config/bilibili-videos.json', import.meta.url ), 'utf8' ),
) );
const persistedYouTube = persistedConfig?.sources.find( ( source ) => source.platform === 'youtube' );
assert.equal( persistedYouTube?.items?.length, 40, 'the configured YouTube playlist should contain all 40 episodes' );
assert.equal( persistedYouTube.items[ 0 ].title, '第1集' );
assert.equal( persistedYouTube.items[ 39 ].title, '第40集' );
assert.equal( persistedYouTube.items[ 0 ].start, '0:02:02' );
assert.equal( persistedYouTube.items[ 0 ].end, '0:45:05' );
const persistedYouTubeEntries = bilibiliVideoPlaylist( persistedConfig.sources )
	.filter( ( entry ) => entry.sourceKey === persistedYouTube.url );
assert.equal( persistedYouTubeEntries.length, 40 );
assert.ok( persistedYouTubeEntries.every( ( entry ) => entry.platform === 'youtube' && entry.videoId ) );
const persistedWalkingDead = persistedConfig.sources.find( ( source ) => source.title === '行尸走肉' );
assert.equal( persistedWalkingDead?.url, 'https://www.bilibili.com/video/BV1qraW65ECz' );
assert.equal( persistedWalkingDead?.items?.length, 177, 'all 177 Bilibili parts are stored in the collection config' );
const persistedWalkingDeadGroup = groupBilibiliVideoPlaylist( bilibiliVideoPlaylist( persistedConfig.sources ) )
	.find( ( group ) => group.source === persistedWalkingDead );
assert.equal( persistedWalkingDeadGroup?.collection, true );
assert.equal( persistedWalkingDeadGroup?.entries.length, 177 );
assert.equal( persistedWalkingDeadGroup?.entries[ 0 ]?.title, 'S1E1' );
assert.equal( persistedWalkingDeadGroup?.entries[ 176 ]?.title, 'S11E24' );
assert.equal( bilibiliVideoDisplayTitle(
	persistedWalkingDeadGroup?.title || '',
	persistedWalkingDeadGroup?.entries[ 0 ]?.title || '',
), '行尸走肉S1E1' );
assert.equal( youtubeVideoId( 'https://youtu.be/dQw4w9WgXcQ?t=10' ), 'dQw4w9WgXcQ' );
assert.equal( youtubePlaylistId( 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890' ), 'PL1234567890' );
const embedUrl = new URL( youtubeEmbedUrl( 'dQw4w9WgXcQ', {
	autoplay: true,
	startSeconds: 75,
	origin: 'http://127.0.0.1:5192',
} ) );
assert.equal( embedUrl.pathname, '/embed/dQw4w9WgXcQ' );
assert.equal( embedUrl.searchParams.get( 'autoplay' ), '1' );
assert.equal( embedUrl.searchParams.get( 'start' ), '75' );
assert.equal( embedUrl.searchParams.get( 'origin' ), 'http://127.0.0.1:5192' );
assert.equal( embedUrl.searchParams.get( 'widget_referrer' ), 'http://127.0.0.1:5192' );

const initialData = {
	metadata: { playlistMetadataRenderer: { title: '测试播放列表' } },
	contents: {
		twoColumnWatchNextResults: {
			playlist: {
				playlist: {
					contents: [
						{
							playlistVideoRenderer: {
								videoId: 'dQw4w9WgXcQ',
								title: { runs: [ { text: '测试剧 EP02' } ] },
								lengthText: { simpleText: '3:33' },
							},
						},
						{
							playlistVideoRenderer: {
								videoId: 'M7lc1UVf-VE',
								title: { simpleText: '测试剧 EP01' },
								lengthText: { simpleText: '1:02:03' },
							},
						},
					],
				},
			},
		},
	},
};
const youtubeHtml = `<script>var ytInitialData = ${ JSON.stringify( initialData ) };</script>`;
const youtubePlaylist = await fetchYouTubePlaylist( 'PL1234567890', {
	fetchImpl: async () => ( {
		ok: true,
		status: 200,
		text: async () => youtubeHtml,
	} ),
} );
assert.equal( youtubePlaylist.title, '测试播放列表' );
assert.deepEqual( youtubePlaylist.videos.map( video => video.title ), [ '测试剧 EP01', '测试剧 EP02' ] );
assert.equal( youtubePlaylist.videos[ 0 ].durationSeconds, 3723 );
const youtubeMiddleware = createYouTubePlaylistMiddleware( {
	fetchImpl: async () => ( {
		ok: true,
		status: 200,
		text: async () => youtubeHtml,
	} ),
} );
let middlewareResponse = null;
await youtubeMiddleware(
	{ url: '/api/youtube/playlist?list=PL1234567890', method: 'GET' },
	{
		writeHead( status ) {

			this.statusCode = status;

		},
		end( body ) {

			middlewareResponse = { status: this.statusCode, body: JSON.parse( body ) };

		},
	},
() => assert.fail( 'YouTube playlist middleware should handle its endpoint' ),
);
assert.equal( middlewareResponse?.status, 200 );
assert.equal( middlewareResponse?.body?.videos?.length, 2 );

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

console.log( 'Anchor TV passed: Bilibili-default platforms, YouTube playlist parsing, catalog display filtering, cinematic quality mapping, current snapshot, explicit close, window position/size persistence with legacy compatibility, adapter failure isolation and removable adapter discovery.' );
