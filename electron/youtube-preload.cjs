const { ipcRenderer } = require( 'electron' );

const EVENT_CHANNEL = 'tidewater-bilibili:event';
const COMMAND_CHANNEL = 'tidewater-bilibili:command';
const FOCUS_STYLE_ID = 'anchor-tv-youtube-focus';
const EDGE_EPSILON = 1;
const STATE_INTERVAL_MS = 250;

let config = {
	autoplay: false,
	startSeconds: 0,
	endSeconds: null,
	videoId: '',
	playlistId: '',
	playbackId: 0,
};
let video = null;
let attachedToken = 0;
let observer = null;
let scanTimer = 0;
let lastStateAt = 0;
let advanced = false;
let startApplied = false;
let restorePending = false;
let restoreTargetSeconds = 0;
let lastRestoreSeekAt = 0;
let restorePausedInProgress = false;
let lastManualSeekAt = 0;
let observedVideoKey = null;

function send( type, payload = {} ) {

	try {

		ipcRenderer.sendToHost( EVENT_CHANNEL, { type, ...payload } );

	} catch {}

}

function finiteTime( value ) {

	if ( value === null || value === undefined || value === '' ) return null;
	const number = Number( value );
	return Number.isFinite( number ) && number >= 0 ? number : null;

}

function currentVideoKey() {

	try {

		const url = new URL( window.location.href );
		const videoId = url.pathname.match( /^\/embed\/([0-9A-Za-z_-]{11})(?:\/|$)/ )?.[ 1 ]
			|| config.videoId
			|| '';
		return videoId || `playlist:${ config.playlistId || '' }`;

	} catch {

		return config.videoId || `playlist:${ config.playlistId || '' }`;

	}

}

function isAdActive() {

	return Boolean( document.querySelector(
		'#movie_player.ad-showing, .html5-video-player.ad-showing, .ytp-ad-player-overlay-layout, .ytp-ad-module:not([hidden])',
	) );

}

function activeEnd() {

	const configured = finiteTime( config.endSeconds );
	if ( configured !== null ) return configured;
	return finiteTime( video?.duration );

}

function currentState( extra = {} ) {

	if ( ! video ) return { attached: false, platform: 'youtube', ...extra };
	return {
		attached: true,
		platform: 'youtube',
		playbackId: config.playbackId,
		width: video.videoWidth,
		height: video.videoHeight,
		currentTime: finiteTime( video.currentTime ) || 0,
		duration: finiteTime( video.duration ),
		paused: video.paused,
		ended: video.ended,
		readyState: video.readyState,
		muted: video.muted || video.volume === 0,
		volume: video.volume,
		quality: null,
		ad: isAdActive(),
		...extra,
	};

}

function emitState( force = false ) {

	const now = Date.now();
	if ( ! force && now - lastStateAt < STATE_INTERVAL_MS ) return;
	lastStateAt = now;
	send( 'state', currentState() );

}

function maybeApplyStart( force = false ) {

	if ( ! video || isAdActive() ) return false;
	const start = finiteTime( restoreTargetSeconds ) || finiteTime( config.startSeconds ) || 0;
	if ( start <= 0 ) {

		restorePending = false;
		startApplied = true;
		return true;

	}
	if ( Math.abs( video.currentTime - start ) <= 2 ) {

		restorePending = false;
		startApplied = true;
		return true;

	}
	if ( ! restorePending && startApplied ) return false;
	if ( ! force && video.readyState < 1 ) return false;
	const now = Date.now();
	if ( ! force && now - lastRestoreSeekAt < 900 ) return false;
	lastRestoreSeekAt = now;
	try {

		const player = document.getElementById( 'movie_player' ) || window.player;
		if ( typeof player?.seekTo === 'function' ) player.seekTo( start, true );
		else video.currentTime = start;
		return true;

	} catch {

		return false;

	}

}

async function restorePausedPosition() {

	if ( ! video || config.autoplay || ! restorePending || restorePausedInProgress || isAdActive() ) return false;
	const target = finiteTime( restoreTargetSeconds ) || 0;
	if ( target <= 0 ) return false;
	restorePausedInProgress = true;
	const wasMuted = video.muted;
	try {

		video.muted = true;
		await video.play().catch( () => {} );
		try {

			video.currentTime = target;

		} catch {}
		for ( let attempt = 0; attempt < 20; attempt ++ ) {

			if ( Math.abs( video.currentTime - target ) <= 2 ) break;
			await new Promise( resolveWait => setTimeout( resolveWait, 100 ) );

		}
		video.pause();
		const applied = Math.abs( video.currentTime - target ) <= 3;
		if ( applied ) {

			restorePending = false;
			startApplied = true;

		}
		return applied;

	} finally {

		video.muted = wasMuted;
		restorePausedInProgress = false;

	}

}

function maybePlay() {

	if ( ! video || ! config.autoplay || isAdActive() ) return;
	video.play().catch( ( error ) => send( 'playback-error', { message: error?.message || String( error ) } ) );

}

function maybeAdvance( reason ) {

	if ( ! video || advanced || isAdActive() ) return;
	if ( Date.now() - lastManualSeekAt < 1000 ) return;
	const videoKey = currentVideoKey();
	if ( observedVideoKey === null ) {

		observedVideoKey = videoKey;

	} else if ( videoKey !== observedVideoKey ) {

		observedVideoKey = videoKey;
		reason = 'page-change';

	}
	const end = activeEnd();
	if ( end === null || end <= 0 ) return;
	const reachedBoundary = reason === 'ended' || reason === 'page-change';
	if ( ! reachedBoundary && video.currentTime + EDGE_EPSILON < end ) return;
	advanced = true;
	try {

		video.pause();

	} catch {}
	send( 'edge', {
		reason,
		playbackId: config.playbackId,
		currentTime: reachedBoundary ? end : video.currentTime,
		duration: finiteTime( video.duration ),
		endSeconds: end,
	} );

}

function attachVideo( next ) {

	if ( ! next || next === video ) return;
	video = next;
	video.loop = false;
	if ( observedVideoKey === null ) observedVideoKey = currentVideoKey();
	const token = ++ attachedToken;
	startApplied = false;
	advanced = false;
	const eventNames = [ 'loadedmetadata', 'canplay', 'durationchange', 'timeupdate', 'seeking', 'seeked', 'play', 'playing', 'pause', 'ended', 'ratechange', 'volumechange', 'error' ];
	for ( const name of eventNames ) {

		next.addEventListener( name, () => {

			if ( token !== attachedToken || video !== next ) return;
			if ( name === 'loadedmetadata' ) {

				maybeApplyStart();
				maybePlay();
				void restorePausedPosition();

			} else if ( name === 'canplay' ) {

				maybeApplyStart( true );
				void restorePausedPosition();

			} else if ( name === 'playing' ) {

				maybeApplyStart( true );

			} else if ( name === 'ended' ) {

				maybeAdvance( 'ended' );

			} else if ( name === 'seeking' || name === 'seeked' || name === 'timeupdate' ) {

				const target = finiteTime( restoreTargetSeconds ) || 0;
				if ( restorePending && target > 0 ) {

					if ( Math.abs( video.currentTime - target ) <= 2 || video.currentTime > target + 2 ) {

						restorePending = false;
						startApplied = true;

					} else if ( name === 'timeupdate' ) {

						maybeApplyStart();

					}

				}
				maybeAdvance( name );

			}
			emitState( name !== 'timeupdate' );

		} );

	}
	send( 'video-ready', currentState() );
	emitState( true );

}

function scanVideo() {

	const candidates = [ ...document.querySelectorAll( 'video' ) ]
		.filter( ( candidate ) => ! candidate.closest( '.ytp-ad-preview-container, .ytp-ad-image-overlay' ) );
	const next = candidates.sort( ( a, b ) => b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight )[ 0 ] || null;
	if ( next !== video ) attachVideo( next );
	if ( video?.loop ) video.loop = false;

}

function installFocusMode() {

	if ( document.getElementById( FOCUS_STYLE_ID ) ) return;
	const style = document.createElement( 'style' );
	style.id = FOCUS_STYLE_ID;
	style.textContent = `
		html, body { margin: 0 !important; overflow: hidden !important; background: #000 !important; }
		#movie_player, .html5-video-player, .html5-video-container, video {
			position: fixed !important;
			inset: 0 !important;
			width: 100vw !important;
			height: 100vh !important;
			max-width: none !important;
			max-height: none !important;
			margin: 0 !important;
			border: 0 !important;
			border-radius: 0 !important;
			background: #000 !important;
		}
		video { object-fit: contain !important; }
		.ytp-chrome-top, .ytp-chrome-bottom, .ytp-gradient-top, .ytp-gradient-bottom,
		.ytp-pause-overlay, .ytp-cards-teaser, .ytp-ce-element, .ytp-watermark,
		.ytp-youtube-button, .ytp-share-button, .ytp-watch-later-button,
		.ytp-timely-actions-content, .ytp-bezel,
		#player-control-overlay, #player-controls, .ytPlayerControlsContainerHost,
		.player-control-overlay, .player-controls-content, .player-controls-background,
		.player-controls-background-container, .player-controls-top,
		.ytmVideoInfoHost, .fullscreen-action-menu,
		.ytp-popup, .ytp-settings-menu, .ytp-panel-menu,
		tp-yt-iron-dropdown, ytd-menu-popup-renderer, yt-sheet-view-model,
		bottom-sheet-container, bottom-sheet-layout, #bottom-sheet-wrapper,
		.ytSpecBottomSheetLayoutHost, .ytSpecBottomSheetLayoutContainer,
		.ytSpecBottomSheetLayoutContentWrapper, .ytSpecBottomSheetLayoutBottomSheetContent {
			display: none !important;
			opacity: 0 !important;
			visibility: hidden !important;
			pointer-events: none !important;
		}
	`;
	( document.head || document.documentElement ).append( style );

}

function installVideoClickGuard() {

	const videoSurface = ( target ) => target?.closest?.( 'video, .html5-video-player, #movie_player' ) || null;
	const guard = ( event ) => {

		if ( ! videoSurface( event.target ) ) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		send( event.type === 'dblclick' ? 'player-toggle-playback' : 'player-focus' );
		window.focus();

	};
	document.addEventListener( 'pointerdown', guard, { capture: true, passive: false } );
	document.addEventListener( 'mousedown', guard, true );
	document.addEventListener( 'mouseup', guard, true );
	document.addEventListener( 'click', guard, true );
	document.addEventListener( 'dblclick', guard, true );

}

function installPlayerShortcutBridge() {

	document.addEventListener( 'keydown', ( event ) => {

		if ( event.code !== 'BracketRight' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		send( 'player-shortcut', { code: event.code, key: event.key, repeat: event.repeat } );

	}, true );

}

function installContextMenuBridge() {

	document.addEventListener( 'contextmenu', ( event ) => {

		event.preventDefault();
		event.stopImmediatePropagation();
		send( 'context-menu', {
			x: Number.isFinite( event.clientX ) ? event.clientX : 0,
			y: Number.isFinite( event.clientY ) ? event.clientY : 0,
		} );

	}, true );

}

function boot() {

	installFocusMode();
	installVideoClickGuard();
	installPlayerShortcutBridge();
	installContextMenuBridge();
	scanVideo();
	observer?.disconnect();
	if ( document.body ) {

		observer = new MutationObserver( scanVideo );
		observer.observe( document.body, { childList: true, subtree: true } );

	}
	clearInterval( scanTimer );
	scanTimer = window.setInterval( scanVideo, 1200 );
	send( 'ready' );

}

ipcRenderer.on( COMMAND_CHANNEL, ( _event, command ) => {

	if ( ! command || typeof command !== 'object' ) return;
	if ( command.type === 'configure' ) {

		config = {
			autoplay: Boolean( command.autoplay ),
			startSeconds: finiteTime( command.startSeconds ) || 0,
			endSeconds: finiteTime( command.endSeconds ),
			videoId: String( command.videoId || '' ),
			playlistId: String( command.playlistId || '' ),
			playbackId: Number.isFinite( Number( command.playbackId ) ) ? Number( command.playbackId ) : 0,
		};
		advanced = false;
		startApplied = false;
		restoreTargetSeconds = config.startSeconds;
		restorePending = restoreTargetSeconds > 0;
		lastRestoreSeekAt = 0;
		observedVideoKey = currentVideoKey();
		if ( video ) {

			maybeApplyStart();
			maybePlay();
			void restorePausedPosition();

		}
		emitState( true );
		return;

	}
	if ( command.type === 'play' ) {

		maybeApplyStart( true );
		video?.play().catch( () => {} );
		return;

	}
	if ( command.type === 'pause' ) {

		video?.pause();
		return;

	}
	if ( command.type === 'mute' ) {

		if ( video ) {

			video.muted = Boolean( command.muted );
			if ( ! video.muted && video.volume === 0 ) video.volume = 0.6;

		}
		return;

	}
	if ( command.type === 'volume' ) {

		const volume = Math.max( 0, Math.min( 1, Number( command.volume ) || 0 ) );
		if ( video ) {

			video.volume = volume;
			if ( volume > 0 ) video.muted = false;

		}
		return;

	}
	if ( command.type === 'seek' ) {

		const target = finiteTime( command.time );
		if ( target === null || ! video ) return;
		restorePending = false;
		startApplied = true;
		lastManualSeekAt = Date.now();
		advanced = false;
		try {

			video.currentTime = target;

		} catch {}
		emitState( true );

	}

} );

if ( document.readyState === 'loading' ) document.addEventListener( 'DOMContentLoaded', boot, { once: true } );
else boot();
