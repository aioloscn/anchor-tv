const { ipcRenderer, webFrame } = require( 'electron' );

const EVENT_CHANNEL = 'tidewater-bilibili:event';
const COMMAND_CHANNEL = 'tidewater-bilibili:command';
const FOCUS_STYLE_ID = 'tidewater-bilibili-focus';
const EDGE_EPSILON = 1;
const STATE_INTERVAL_MS = 250;

let config = {
	autoplay: false,
	startSeconds: 0,
	endSeconds: null,
	bvid: '',
	page: 1,
	preferredQuality: 80,
	requestQuality: true,
	playbackId: 0,
	volume: 1,
	volumePercent: 100,
	muted: false,
};
let video = null;
let attachedToken = 0;
let observer = null;
let scanTimer = 0;
let mutationScanTimer = 0;
let lastStateAt = 0;
let advanced = false;
let startApplied = false;
let qualityRequested = false;
let qualityTimer = 0;
let subtitleTimer = 0;
let lastManualSeekAt = 0;
let observedVideoKey = null;
let listLoopDisabled = false;
let expectedActualVolume = null;

// Bilibili persists its internal player switches as base64 values. Disable only
// the optional P2P loader while keeping the normal CDN/XHR playback path. Apply
// the setting synchronously before page scripts can start P2P probing.
const FAWKES_KEY = 'bilibili_player_dash_fawkes_config';
const FAWKES_SETTINGS = `(() => {
	try {
		const current = JSON.parse( localStorage.getItem( '${ FAWKES_KEY }' ) || '{}' );
		current[ 'dash_config.rp_disable' ] = btoa( '1' );
		current[ 'dash_config.p2p_disable' ] = btoa( '1' );
		localStorage.setItem( '${ FAWKES_KEY }', JSON.stringify( current ) );
	} catch {}
})()`;
function enforceFawkesP2PDisabled() {

	try {

		const current = JSON.parse( localStorage.getItem( FAWKES_KEY ) || '{}' );
		const next = {
			...current,
			'dash_config.rp_disable': btoa( '1' ),
			'dash_config.p2p_disable': btoa( '1' ),
		};
		const serialized = JSON.stringify( next );
		if ( localStorage.getItem( FAWKES_KEY ) !== serialized ) localStorage.setItem( FAWKES_KEY, serialized );
		return true;

	} catch {

		void webFrame.executeJavaScript( FAWKES_SETTINGS ).catch( () => {} );
		return false;

	}

}
enforceFawkesP2PDisabled();

function enforceSinglePlayback() {

	if ( video?.loop ) video.loop = false;
	if ( listLoopDisabled ) return;
	const player = window.player;
	if ( typeof player?.setListLoop !== 'function' ) return;
	try {

		player.setListLoop( false );
		listLoopDisabled = true;

	} catch {}

}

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

function configuredVolume( value, fallback = 1 ) {

	const number = Number( value );
	return Number.isFinite( number ) ? Math.max( 0, Math.min( 1, number ) ) : fallback;

}

function configuredVolumePercent( value, fallback = 100 ) {

	const number = Number( value );
	return Number.isFinite( number ) ? Math.max( 0, Math.min( 100, number ) ) : fallback;

}

function effectiveVolume() {

	return config.muted ? 0 : config.volume * config.volumePercent / 100;

}

function applyAudioPreferences() {

	if ( ! video ) return;
	const actual = effectiveVolume();
	expectedActualVolume = actual;
	video.volume = actual;
	video.muted = Boolean( config.muted ) || config.volume === 0;

}

function activeEnd() {

	const configured = finiteTime( config.endSeconds );
	if ( configured !== null ) return configured;
	return finiteTime( video?.duration );

}

function currentVideoKey() {

	try {

		const url = new URL( window.location.href );
		const bvid = url.pathname.match( /\/video\/(BV[0-9A-Za-z]+)/i )?.[ 1 ] || config.bvid || '';
		const page = Math.max( 1, Number( url.searchParams.get( 'p' ) ) || 1 );
		return `${ bvid }:${ page }`;

	} catch {

		return `${ config.bvid || '' }:${ config.page || 1 }`;

	}

}

function currentQuality() {

	const active = document.querySelector(
		'.bpx-player-ctrl-quality-menu-item.bpx-state-active, .bpx-player-ctrl-quality-menu-item[aria-checked="true"]'
	);
	const activeQn = Number( active?.dataset.value );
	if ( Number.isFinite( activeQn ) && activeQn >= 0 ) return activeQn;
	try {

		const playerQn = Number( window.player?.getQuality?.() );
		if ( Number.isFinite( playerQn ) && playerQn >= 0 ) return playerQn;

	} catch {}
	return null;

}

function currentState( extra = {} ) {

	if ( ! video ) return { attached: false, ...extra };
	return {
		attached: true,
		playbackId: config.playbackId,
		width: video.videoWidth,
		height: video.videoHeight,
		currentTime: finiteTime( video.currentTime ) || 0,
		duration: finiteTime( video.duration ),
		paused: video.paused,
		ended: video.ended,
		readyState: video.readyState,
		muted: Boolean( config.muted ) || config.volume === 0,
		volume: config.volume,
		volumePercent: config.volumePercent,
		effectiveVolume: effectiveVolume(),
		quality: currentQuality(),
		...extra,
	};

}

function emitState( force = false ) {

	const now = Date.now();
	if ( ! force && now - lastStateAt < STATE_INTERVAL_MS ) return;
	lastStateAt = now;
	send( 'state', currentState() );

}

function maybeApplyStart() {

	if ( ! video || startApplied || video.readyState < 1 ) return;
	const start = finiteTime( config.startSeconds ) || 0;
	if ( start <= 0 ) {

		startApplied = true;
		return;

	}
	startApplied = true;
	if ( Math.abs( video.currentTime - start ) > 2 ) {

		try {

			video.currentTime = start;

		} catch {}

	}

}

function maybePlay() {

	if ( ! video || ! config.autoplay ) return;
	video.play().catch( ( error ) => send( 'playback-error', { message: error?.message || String( error ) } ) );

}

function maybeAdvance( reason ) {

	if ( ! video || advanced ) return;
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

function findQualityItem( qn ) {

	const root = document.querySelector( '.bpx-player-ctrl-quality' );
	if ( ! root ) return null;
	return root.querySelector( `.bpx-player-ctrl-quality-menu-item[data-value="${ Number( qn ) }"]` );

}

function requestQuality( qn ) {

	if ( ! document.querySelector( '.bpx-player-ctrl-quality' ) ) return false;
	if ( currentQuality() === Number( qn ) ) {

		send( 'quality-requested', { qn: Number( qn ) } );
		return true;

	}
	const item = findQualityItem( qn );
	if ( ! item ) return false;
	if ( item.getAttribute( 'aria-disabled' ) === 'true'
		|| item.classList.contains( 'bpx-state-disabled' )
		|| item.disabled ) return false;
	const result = document.querySelector( '.bpx-player-ctrl-quality-result' );
	try {

		result?.click();
		item.click();
		send( 'quality-requested', { qn: Number( qn ) } );
		return true;

	} catch ( error ) {

		send( 'quality-error', { qn: Number( qn ), message: error?.message || String( error ) } );
		return false;

	}

}

function scheduleQuality( attempt = 0 ) {

	clearTimeout( qualityTimer );
	if ( ! config.requestQuality ) return;
	if ( qualityRequested ) return;
	const qn = Number( config.preferredQuality );
	if ( ! Number.isFinite( qn ) || qn < 0 ) return;
	qualityTimer = setTimeout( () => {

		if ( qualityRequested ) return;
		qualityRequested = requestQuality( qn );
		if ( ! qualityRequested && attempt < 20 ) scheduleQuality( attempt + 1 );

	}, attempt === 0 ? 900 : 500 );

}

function attachVideo( next ) {

	if ( ! next || next === video ) return;
	video = next;
	video.loop = false;
	applyAudioPreferences();
	enforceSinglePlayback();
	if ( observedVideoKey === null ) observedVideoKey = currentVideoKey();
	const token = ++ attachedToken;
	startApplied = false;
	advanced = false;
	qualityRequested = false;
	const eventNames = [ 'loadedmetadata', 'durationchange', 'timeupdate', 'seeking', 'seeked', 'play', 'playing', 'pause', 'ended', 'ratechange', 'volumechange', 'error' ];
	for ( const name of eventNames ) {

		next.addEventListener( name, () => {

			if ( token !== attachedToken || video !== next ) return;
			if ( name === 'loadedmetadata' ) {

				maybeApplyStart();
				maybePlay();
				scheduleQuality();

			} else if ( name === 'volumechange' ) {

				const actual = configuredVolume( video.volume, 0 );
				const expected = expectedActualVolume;
				expectedActualVolume = null;
				if ( expected === null || Math.abs( actual - expected ) > 0.002 ) {

					config.volume = actual;
					config.muted = Boolean( video.muted );
					applyAudioPreferences();

				} else {

					config.muted = Boolean( video.muted );

				}

			} else if ( name === 'ended' ) {

				maybeAdvance( 'ended' );

			} else if ( name === 'seeking' || name === 'seeked' || name === 'timeupdate' ) {

				maybeAdvance( name );

			}
			emitState( name !== 'timeupdate' );

		} );

	}
	send( 'video-ready', currentState() );
	emitState( true );
	scheduleQuality();
	scheduleDefaultSubtitlesOff();

}

function scheduleDefaultSubtitlesOff() {

	clearTimeout( subtitleTimer );
	const startedAt = Date.now();
	let lastClickAt = 0;
	const check = () => {

		const close = document.querySelector( '.bpx-player-ctrl-subtitle-close-switch' );
		const now = Date.now();
		if ( close && ! close.classList.contains( 'bpx-state-active' ) && now - lastClickAt >= 750 ) {

			lastClickAt = now;
			close.click();

		}
		if ( now - startedAt < 8000 ) subtitleTimer = setTimeout( check, 250 );

	};
	check();

}

function stripPlayerTitles( root = document ) {

	for ( const element of root.querySelectorAll?.( '[title]' ) || [] ) {

		if ( element.closest?.( '#playerWrap, .bpx-player-container, .bpx-player-video-area, .bpx-player-video-wrap, .bpx-player-control-wrap, .bpx-player-top-wrap' ) ) {

			element.removeAttribute( 'title' );

		}

	}

}

function scanVideo() {

	const candidates = [ ...document.querySelectorAll( 'video' ) ]
		.filter( ( candidate ) => ! candidate.closest( '.bpx-player-credit, .bpx-player-ad' ) );
	const next = candidates.sort( ( a, b ) => b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight )[ 0 ] || null;
	if ( next !== video ) attachVideo( next );
	if ( video?.loop ) video.loop = false;
	enforceFawkesP2PDisabled();
	enforceSinglePlayback();
	stripPlayerTitles();

}

function scheduleScanVideo() {

	clearTimeout( mutationScanTimer );
	mutationScanTimer = setTimeout( scanVideo, 250 );

}

function installFocusMode() {

	if ( document.getElementById( FOCUS_STYLE_ID ) ) return;
	const style = document.createElement( 'style' );
	style.id = FOCUS_STYLE_ID;
	style.textContent = `
		html, body { overflow: hidden !important; background: #000 !important; }
		#biliMainHeader, .bili-header, .international-header, .mini-header,
		.right-container, #arc_toolbar_report, .commentapp,
		.recommend-list-v1, .video-page-special-card-small, .video-page-game-card-small,
		.ad-report, .bili-footer, .fixed-sidenav-storage { display: none !important; }
		.left-container {
			display: block !important;
			width: 0 !important;
			height: 0 !important;
			min-height: 0 !important;
			overflow: visible !important;
			position: relative !important;
		}
		.left-container > :not(#playerWrap) { display: none !important; }
		#playerWrap, .playerWrap, #bilibili-player, .bpx-player-container {
			position: fixed !important;
			inset: 0 !important;
			z-index: 2147483647 !important;
			width: 100vw !important;
			height: 100vh !important;
			margin: 0 !important;
			border: 0 !important;
			border-radius: 0 !important;
			box-shadow: none !important;
		}
		.bpx-player-control-wrap, .bpx-player-top-wrap, .bpx-player-sending-bar,
		.bpx-player-ending-wrap, .bpx-player-context-area, .bpx-player-relation-wrap,
		.bpx-player-mini-warp, .bili-mini-mask, .bili-mini-login {
			display: none !important;
		}
		.bpx-player-row-dm-wrap, .bpx-player-adv-dm-wrap, .bpx-player-bas-dm-wrap,
		.bpx-player-dm-root, .bpx-player-sending-area, .bpx-player-dm-setting,
		.bpx-player-dm-switch { display: none !important; }
		.bpx-player-subtitle-wrap,
		.bpx-player-subtitle-panel,
		[class^="bpx-player-subtitle-panel"],
		[class^="bili-subtitle-x-subtitle-panel"] { display: none !important; }
		.bpx-player-video-area, .bpx-player-video-wrap, video {
			width: 100% !important;
			height: 100% !important;
		}
		video { object-fit: contain !important; background: #000 !important; }
	`;
	( document.head || document.documentElement ).append( style );

}

function installVideoClickGuard() {

	const videoSurface = ( target ) => target?.closest?.( 'video, .bpx-player-video-area, .bpx-player-video-wrap' ) || null;
	document.addEventListener( 'pointerdown', ( event ) => {

		if ( ! videoSurface( event.target ) ) return;
		send( 'player-focus' );
		window.focus();

	}, { capture: true, passive: true } );
	document.addEventListener( 'click', ( event ) => {

		if ( ! videoSurface( event.target ) ) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		send( 'player-focus' );
		window.focus();

	}, true );
	document.addEventListener( 'dblclick', ( event ) => {

		if ( ! videoSurface( event.target ) ) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		send( 'player-toggle-playback' );
		window.focus();

	}, true );

}

function installPlayerShortcutBridge() {

	const forwardedCodes = new Set( [
		'ArrowLeft',
		'ArrowRight',
		'ArrowUp',
		'ArrowDown',
		'Space',
		'BracketRight',
	] );
	document.addEventListener( 'keydown', ( event ) => {

		if ( event.isComposing || event.ctrlKey || event.metaKey || event.altKey || ! forwardedCodes.has( event.code ) ) return;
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
	enforceSinglePlayback();
	observer?.disconnect();
	if ( document.body ) {

		observer = new MutationObserver( scheduleScanVideo );
		observer.observe( document.body, { childList: true, subtree: true } );

	}
	clearInterval( scanTimer );
	scanTimer = window.setInterval( scanVideo, 1200 );
	enforceFawkesP2PDisabled();
	document.addEventListener( 'mouseover', ( event ) => {

		if ( event.target?.closest?.( '#playerWrap, .bpx-player-container, .bpx-player-video-area, .bpx-player-video-wrap, .bpx-player-control-wrap, .bpx-player-top-wrap' ) ) {

			event.target.removeAttribute?.( 'title' );

		}

	}, true );
	scheduleDefaultSubtitlesOff();
	send( 'ready' );

}

ipcRenderer.on( COMMAND_CHANNEL, ( _event, command ) => {

	if ( ! command || typeof command !== 'object' ) return;
	if ( command.type === 'configure' ) {

		config = {
			autoplay: Boolean( command.autoplay ),
			startSeconds: finiteTime( command.startSeconds ) || 0,
			endSeconds: finiteTime( command.endSeconds ),
			bvid: String( command.bvid || '' ),
			page: Math.max( 1, Number( command.page ) || 1 ),
			preferredQuality: Number.isFinite( Number( command.preferredQuality ) ) ? Number( command.preferredQuality ) : 80,
			requestQuality: command.requestQuality !== false,
			playbackId: Number.isFinite( Number( command.playbackId ) ) ? Number( command.playbackId ) : 0,
			volume: configuredVolume( command.volume, config.volume ),
			volumePercent: configuredVolumePercent( command.volumePercent, 100 ),
			muted: command.muted === undefined ? config.muted : Boolean( command.muted ),
		};
		advanced = false;
		startApplied = false;
		observedVideoKey = currentVideoKey();
		qualityRequested = false;
		if ( video ) {

			applyAudioPreferences();
			maybeApplyStart();
			maybePlay();
			scheduleQuality();

		}
		emitState( true );
		return;

	}
	if ( command.type === 'play' ) {

		video?.play().catch( () => {} );
		return;

	}
	if ( command.type === 'pause' ) {

		video?.pause();
		return;

	}
	if ( command.type === 'mute' ) {

		config.muted = Boolean( command.muted );
		if ( ! config.muted && config.volume === 0 ) config.volume = 0.6;
		applyAudioPreferences();
		return;

	}
	if ( command.type === 'volume' ) {

		const volume = Math.max( 0, Math.min( 1, Number( command.volume ) || 0 ) );
		config.volume = volume;
		if ( volume > 0 ) config.muted = false;
		applyAudioPreferences();
		return;

	}
	if ( command.type === 'volume-percent' ) {

		config.volumePercent = configuredVolumePercent( command.volumePercent, 100 );
		applyAudioPreferences();
		emitState( true );
		return;

	}
	if ( command.type === 'seek' ) {

		const target = finiteTime( command.time );
		if ( target === null || ! video ) return;
		lastManualSeekAt = Date.now();
		advanced = false;
		try {

			video.currentTime = target;

		} catch {}
		emitState( true );
		return;

	}
	if ( command.type === 'quality' ) {

		qualityRequested = requestQuality( Number( command.qn ) );
		return;

	}

} );

if ( document.readyState === 'loading' ) document.addEventListener( 'DOMContentLoaded', boot, { once: true } );
else boot();
