const { app, BrowserWindow, session } = require( 'electron' );
const { readFileSync } = require( 'node:fs' );
const { join } = require( 'node:path' );

app.commandLine.appendSwitch( 'autoplay-policy', 'no-user-gesture-required' );

async function main() {

	await app.whenReady();
	const proxyRules = process.env.HTTPS_PROXY?.trim() || process.env.HTTP_PROXY?.trim() || '';
	const youtubeSession = session.fromPartition( 'persist:anchor-tv-youtube' );
	if ( proxyRules ) {

		await youtubeSession.setProxy( {
			proxyRules,
			proxyBypassRules: 'localhost;127.0.0.1;<local>',
		} );

	}
	const rendererOrigin = 'http://127.0.0.1:5192';
	youtubeSession.webRequest.onBeforeSendHeaders( {
		urls: [ 'https://www.youtube.com/embed/*' ],
	}, ( details, callback ) => {

		const requestHeaders = { ...details.requestHeaders };
		for ( const name of Object.keys( requestHeaders ) ) {

			if ( /^(?:referer|origin)$/i.test( name ) ) delete requestHeaders[ name ];

		}
		requestHeaders.Referer = `${ rendererOrigin }/anchor-tv/index.html`;
		requestHeaders.Origin = rendererOrigin;
		callback( { requestHeaders } );

	} );
	const { fetchYouTubePlaylist } = await import( '../tools/youtube-playlist.mjs' );
	const config = JSON.parse( readFileSync( join( __dirname, '..', 'config', 'bilibili-videos.json' ), 'utf8' ) );
	const configuredPlaylist = config.sources.find( ( source ) => source.platform === 'youtube' && source.url?.includes( 'list=' ) );
	let configuredPlaylistId = '';
	try {

		configuredPlaylistId = new URL( configuredPlaylist?.url || '' ).searchParams.get( 'list' ) || '';

	} catch {}
	const playlistId = process.env.ANCHOR_TV_YOUTUBE_PLAYLIST || configuredPlaylistId;
	if ( ! playlistId ) throw new Error( '配置文件里没有 YouTube 播放列表' );
	const playlist = await fetchYouTubePlaylist( playlistId );
	const window = new BrowserWindow( {
		show: false,
		webPreferences: {
			partition: 'persist:anchor-tv-youtube',
			preload: join( __dirname, '..', 'electron', 'youtube-preload.cjs' ),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			backgroundThrottling: false,
		},
	} );
	let playbackAttached = false;
	let playbackError = '';
	let nativeControls = null;
	let nativeMenu = null;
	let clickGuard = null;
	let seekRestore = null;
	let playbackAdvance = null;
	try {

		const playbackUrl = new URL( `https://www.youtube.com/embed/${ encodeURIComponent( playlist.videos[ 0 ].videoId ) }` );
		playbackUrl.searchParams.set( 'autoplay', '1' );
		playbackUrl.searchParams.set( 'origin', rendererOrigin );
		playbackUrl.searchParams.set( 'widget_referrer', rendererOrigin );
		await window.loadURL( playbackUrl.href );
		for ( let attempt = 0; attempt < 60; attempt ++ ) {

			const state = await window.webContents.executeJavaScript( `(() => ({
				attached: Boolean(document.querySelector("video.html5-main-video, video")),
				readyState: Number(document.querySelector("video.html5-main-video, video")?.readyState) || 0,
				error: String(document.querySelector(".ytp-error")?.innerText || "").replace(/\\s+/g, " ").trim(),
			}))()` ).catch( () => ( { attached: false, readyState: 0, error: '' } ) );
			playbackAttached = state.attached;
			playbackError = state.error;
			if ( playbackError || playbackAttached && state.readyState >= 1 ) break;
			await new Promise( resolveWait => setTimeout( resolveWait, 250 ) );

		}
		nativeControls = await window.webContents.executeJavaScript( `(() => {
			const roots = [document];
			const visit = root => {
				for (const element of root.querySelectorAll?.("*") || []) {
					if (element.shadowRoot) {
						roots.push(element.shadowRoot);
						visit(element.shadowRoot);
					}
				}
			};
			visit(document);
			const stateFor = selector => roots.flatMap(root => [...root.querySelectorAll(selector)]).map(element => {
				const style = getComputedStyle(element);
				const rect = element.getBoundingClientRect();
				return {
					display: style.display,
					visibility: style.visibility,
					opacity: style.opacity,
					width: Math.round(rect.width),
					height: Math.round(rect.height),
					className: String(element.className || "").slice(0, 180),
				};
			});
			return {
				roots: roots.length,
				top: stateFor(".ytp-chrome-top"),
				bottom: stateFor(".ytp-chrome-bottom"),
				controls: stateFor(".ytp-control-bar, .ytp-progress-bar-container, .ytp-title"),
				playerControls: stateFor("#player-control-overlay, #player-controls, .ytPlayerControlsContainerHost"),
				qualityApi: (() => {
					const player = document.getElementById("movie_player") || window.player;
					return {
						player: Boolean(player),
						levels: typeof player?.getAvailableQualityLevels === "function" ? player.getAvailableQualityLevels() : [],
						quality: typeof player?.getPlaybackQuality === "function" ? player.getPlaybackQuality() : null,
						label: typeof player?.getPlaybackQualityLabel === "function" ? player.getPlaybackQualityLabel() : "",
						setRange: typeof player?.setPlaybackQualityRange === "function",
						setQuality: typeof player?.setPlaybackQuality === "function",
						playerState: typeof player?.getPlayerState === "function" ? player.getPlayerState() : null,
						adShowing: Boolean(document.querySelector("#movie_player.ad-showing, .html5-video-player.ad-showing")),
						adModules: [...document.querySelectorAll(".ytp-ad-module:not([hidden]), .ytp-ad-player-overlay-layout")].filter(element => {
							const style = getComputedStyle(element);
							return style.display !== "none" && style.visibility !== "hidden";
						}).length,
					};
				})(),
			};
		})()` ).catch( () => null );
		nativeMenu = await window.webContents.executeJavaScript( `(async () => {
			const wait = milliseconds => new Promise( resolveWait => setTimeout( resolveWait, milliseconds ) );
			const settings = document.querySelector( ".player-settings-icon" );
			settings?.click();
			await wait( 350 );
			const qualityEntry = [ ...document.querySelectorAll( "[role=menuitem]" ) ]
				.find( element => /画质|quality/i.test( String( element.innerText || element.getAttribute?.( "aria-label" ) || "" ) ) );
			qualityEntry?.click();
			await wait( 350 );
			const option = [ ...document.querySelectorAll( "[role=menuitem]" ) ]
				.find( element => /^1080p?$/i.test( String( element.innerText || "" ).trim() ) );
			const chain = [];
			let node = option;
			while ( node && node !== document.body ) {
				chain.push( {
					tag: node.tagName,
					id: node.id || "",
					className: String( node.className || "" ).slice( 0, 180 ),
					role: node.getAttribute?.( "role" ) || "",
				} );
				node = node.parentElement;
			}
			const visible = [ ...document.querySelectorAll(
				".ytp-popup, .ytp-settings-menu, .ytp-panel-menu, tp-yt-iron-dropdown, ytd-menu-popup-renderer, yt-sheet-view-model, [role=dialog]"
			) ].filter( element => {
				const style = getComputedStyle( element );
				const rect = element.getBoundingClientRect();
				return style.display !== "none" && style.visibility !== "hidden" && Number( style.opacity ) !== 0 && rect.width > 0 && rect.height > 0;
			} ).map( element => ( {
				tag: element.tagName,
				id: element.id || "",
				className: String( element.className || "" ).slice( 0, 180 ),
				role: element.getAttribute?.( "role" ) || "",
			} ) );
			settings?.click();
			return { chain, visible };
		})()` ).catch( () => null );
		const wasPlaying = await window.webContents.executeJavaScript( `(async () => {
			const video = document.querySelector( "video.html5-main-video, video" );
			if ( ! video ) return false;
			try { await video.play(); } catch {}
			await new Promise( resolveWait => setTimeout( resolveWait, 500 ) );
			return ! video.paused;
		})()` ).catch( () => false );
		if ( wasPlaying ) {

			const bounds = window.getContentBounds();
			window.webContents.sendInputEvent( { type: 'mouseMove', x: Math.round( bounds.width / 2 ), y: Math.round( bounds.height / 2 ) } );
			window.webContents.sendInputEvent( { type: 'mouseDown', x: Math.round( bounds.width / 2 ), y: Math.round( bounds.height / 2 ), button: 'left', clickCount: 1 } );
			window.webContents.sendInputEvent( { type: 'mouseUp', x: Math.round( bounds.width / 2 ), y: Math.round( bounds.height / 2 ), button: 'left', clickCount: 1 } );
			await new Promise( resolveWait => setTimeout( resolveWait, 350 ) );
			const pausedAfterClick = await window.webContents.executeJavaScript(
				'document.querySelector( "video.html5-main-video, video" )?.paused !== false',
			).catch( () => true );
			clickGuard = { wasPlaying, pausedAfterClick, passed: ! pausedAfterClick };

		}
		window.webContents.send( 'tidewater-bilibili:command', {
			type: 'configure',
			autoplay: false,
			startSeconds: 321,
			endSeconds: null,
			videoId: playlist.videos[ 0 ].videoId,
			playlistId: '',
			playbackId: 9001,
		} );
		await new Promise( resolveWait => setTimeout( resolveWait, 1000 ) );
		seekRestore = await window.webContents.executeJavaScript( `(() => {
			const video = document.querySelector( "video.html5-main-video, video" );
			const player = document.getElementById( "movie_player" ) || window.player;
			return {
				currentTime: Number( video?.currentTime ) || 0,
				playerCurrentTime: typeof player?.getCurrentTime === "function" ? Number( player.getCurrentTime() ) : null,
				playerState: typeof player?.getPlayerState === "function" ? player.getPlayerState() : null,
				duration: Number( video?.duration ) || 0,
				paused: video?.paused !== false,
				readyState: video?.readyState ?? null,
			};
		})()` ).catch( () => null );
		window.webContents.send( 'tidewater-bilibili:command', { type: 'play' } );
		await new Promise( resolveWait => setTimeout( resolveWait, 1500 ) );
		playbackAdvance = await window.webContents.executeJavaScript( `(() => {
			const video = document.querySelector( "video.html5-main-video, video" );
			const player = document.getElementById( "movie_player" ) || window.player;
			return {
				currentTime: Number( video?.currentTime ) || 0,
				playerCurrentTime: typeof player?.getCurrentTime === "function" ? Number( player.getCurrentTime() ) : null,
				playerState: typeof player?.getPlayerState === "function" ? player.getPlayerState() : null,
				paused: video?.paused !== false,
				readyState: video?.readyState ?? null,
			};
		})()` ).catch( () => null );
		if ( ! playbackAttached || playbackError ) throw new Error( `YouTube playback failed: ${ playbackError || 'video element unavailable' }` );
		const visibleNativeControls = nativeControls?.playerControls?.filter( ( state ) =>
			state.display !== 'none' && state.visibility !== 'hidden' && Number( state.opacity ) !== 0 );
		if ( visibleNativeControls?.length ) throw new Error( 'YouTube native controls are still visible' );
		if ( ! nativeControls?.qualityApi?.levels?.includes( 'hd1080' ) || ! nativeControls.qualityApi.setRange ) {
			throw new Error( 'YouTube quality controls are unavailable' );
		}
		if ( nativeMenu?.visible?.length ) throw new Error( 'YouTube native menu is still visible' );
		if ( clickGuard && ! clickGuard.passed ) throw new Error( 'Clicking the YouTube video paused playback' );
		if ( ! seekRestore || Math.abs( seekRestore.currentTime - 321 ) > 3 ) {
			throw new Error( 'YouTube playback did not restore the saved position' );
		}

	} finally {

		window.destroy();

	}
	process.stdout.write( `${ JSON.stringify( {
		title: playlist.title,
		count: playlist.videos.length,
		first: playlist.videos[ 0 ],
		playbackAttached,
		playbackError,
		nativeControls,
		nativeMenu,
		clickGuard,
		seekRestore,
		playbackAdvance,
	} ) }\n` );

}

main().then( () => app.exit( 0 ), ( error ) => {

	process.stderr.write( `${ error?.stack || error }\n` );
	app.exit( 1 );

} );
