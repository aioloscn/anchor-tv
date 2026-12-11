const { ipcRenderer } = require( 'electron' );

const EVENT_CHANNEL = 'tidewater-bilibili:event';
const COMMAND_CHANNEL = 'tidewater-bilibili:command';
const EDGE_EPSILON = 1;
const STATE_INTERVAL_MS = 250;

let config = {
	autoplay: false,
	startSeconds: 0,
	endSeconds: null,
	mediaUrl: '',
	playbackId: 0,
	volume: 1,
	volumePercent: 100,
	muted: false,
};
let video = null;
let playbackId = 0;
let currentMediaUrl = '';
let advanced = false;
let startApplied = false;
let readySent = false;
let lastStateAt = 0;
let lastManualSeekAt = 0;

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

function activeEnd() {

	const configured = finiteTime( config.endSeconds );
	if ( configured !== null ) return configured;
	return finiteTime( video?.duration );

}

function currentState( extra = {} ) {

	const attached = Boolean( video && video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0 );
	if ( ! attached ) return {
		attached: false,
		platform: 'local',
		playbackId,
		...extra,
	};
	return {
		attached: true,
		platform: 'local',
		playbackId,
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
		effectiveVolume: config.muted ? 0 : config.volume * config.volumePercent / 100,
		quality: null,
		...extra,
	};

}

function emitState( force = false ) {

	const now = Date.now();
	if ( ! force && now - lastStateAt < STATE_INTERVAL_MS ) return;
	lastStateAt = now;
	send( 'state', currentState() );

}

function applyStart( force = false ) {

	if ( ! video || video.readyState < 1 ) return false;
	const start = finiteTime( config.startSeconds ) || 0;
	if ( start <= 0 || Math.abs( video.currentTime - start ) <= 2 ) {

		startApplied = true;
		return true;

	}
	if ( startApplied ) return false;
	try {

		video.currentTime = start;
		startApplied = true;
		return true;

	} catch {

		return false;

	}

}

function applyAudioPreferences() {

	if ( ! video ) return;
	const requestedVolume = Number( config.volume );
	const volume = Number.isFinite( requestedVolume )
		? Math.max( 0, Math.min( 1, requestedVolume ) )
		: 1;
	video.volume = volume * config.volumePercent / 100;
	video.muted = Boolean( config.muted ) || volume === 0;

}

function maybePlay() {

	if ( ! video || ! config.autoplay || ! currentMediaUrl ) return;
	const attempt = video.play();
	if ( attempt?.then ) {

		attempt.then( () => applyAudioPreferences() ).catch( error => send( 'playback-error', {
			message: error?.message || String( error ),
		} ) );

	}

}

function announceVideoReady() {

	if ( ! video || readySent || video.readyState < 1 || ! video.videoWidth || ! video.videoHeight ) return;
	readySent = true;
	send( 'video-ready', currentState() );
	emitState( true );

}

function maybeAdvance( reason ) {

	if ( ! video || advanced ) return;
	if ( Date.now() - lastManualSeekAt < 1000 ) return;
	const end = activeEnd();
	if ( end === null || end <= 0 ) return;
	const reachedBoundary = reason === 'ended';
	if ( ! reachedBoundary && video.currentTime + EDGE_EPSILON < end ) return;
	advanced = true;
	try {

		video.pause();

	} catch {}
	send( 'edge', {
		reason,
		playbackId,
		currentTime: reachedBoundary ? end : video.currentTime,
		duration: finiteTime( video.duration ),
		endSeconds: end,
	} );

}

function loadMedia() {

	if ( ! video || ! config.mediaUrl ) return false;
	let nextUrl = '';
	try {

		nextUrl = new URL( config.mediaUrl, location.href ).href;

	} catch {

		return false;

	}
	if ( nextUrl === currentMediaUrl ) return true;
	currentMediaUrl = nextUrl;
	advanced = false;
	startApplied = false;
	readySent = false;
	lastManualSeekAt = 0;
	try {

		video.pause();

	} catch {}
	video.src = nextUrl;
	video.load();
	return true;

}

function attachVideo( next ) {

	if ( ! next ) return false;
	video = next;
	video.controls = false;
	video.loop = false;
	video.disablePictureInPicture = true;
	const events = [
		'loadedmetadata',
		'loadeddata',
		'canplay',
		'timeupdate',
		'seeking',
		'seeked',
		'play',
		'playing',
		'pause',
		'ended',
		'volumechange',
		'error',
	];
	for ( const name of events ) {

		video.addEventListener( name, () => {

			if ( name === 'loadedmetadata' ) {

				applyAudioPreferences();
				applyStart( true );
				announceVideoReady();
				maybePlay();

			} else if ( name === 'loadeddata' || name === 'canplay' ) {

				applyStart( true );
				announceVideoReady();
				maybePlay();

			} else if ( name === 'play' || name === 'seeking' ) {

				advanced = false;
				if ( name === 'play' ) applyAudioPreferences();

			} else if ( name === 'playing' ) {

				applyAudioPreferences();

			} else if ( name === 'timeupdate' ) {

				maybeAdvance( name );

			} else if ( name === 'ended' ) {

				maybeAdvance( 'ended' );

			} else if ( name === 'error' ) {

				send( 'playback-error', {
					message: video.error?.message || '本地视频加载失败',
				} );

			}
			emitState( name !== 'timeupdate' );

		} );

	}
	return true;

}

function installInteractionBridge() {

	const isVideoSurface = target => Boolean( target?.closest?.( 'video, body' ) );
	const forwardedCodes = new Set( [ 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'BracketRight' ] );
	document.addEventListener( 'pointerdown', event => {

		if ( ! isVideoSurface( event.target ) ) return;
		send( 'player-focus' );
		window.focus();

	}, { capture: true, passive: true } );
	document.addEventListener( 'dblclick', event => {

		if ( ! isVideoSurface( event.target ) ) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		send( 'player-toggle-playback' );

	}, true );
	document.addEventListener( 'contextmenu', event => {

		event.preventDefault();
		event.stopImmediatePropagation();
		send( 'context-menu', {
			x: Number.isFinite( event.clientX ) ? event.clientX : 0,
			y: Number.isFinite( event.clientY ) ? event.clientY : 0,
		} );

	}, true );
	document.addEventListener( 'keydown', event => {

		if ( event.isComposing || event.ctrlKey || event.metaKey || event.altKey
			|| ! forwardedCodes.has( event.code ) ) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		send( 'player-shortcut', {
			code: event.code,
			key: event.key,
			repeat: event.repeat,
		} );

	}, true );

}

function boot() {

	const element = document.getElementById( 'anchor-tv-local-video' );
	if ( element ) attachVideo( element );
	installInteractionBridge();
	send( 'ready' );

}

ipcRenderer.on( COMMAND_CHANNEL, ( _event, command ) => {

	if ( ! command || typeof command !== 'object' ) return;
	if ( command.type === 'configure' ) {

		const nextPlaybackId = Number.isFinite( Number( command.playbackId ) ) ? Number( command.playbackId ) : 0;
		const resetForPlayback = nextPlaybackId !== 0 && nextPlaybackId !== playbackId;
		const requestedVolume = Number( command.volume );
		const requestedVolumePercent = Number( command.volumePercent );
		config = {
			autoplay: Boolean( command.autoplay ),
			startSeconds: finiteTime( command.startSeconds ) || 0,
			endSeconds: finiteTime( command.endSeconds ),
			mediaUrl: String( command.mediaUrl || '' ),
			playbackId: nextPlaybackId,
			volume: Number.isFinite( requestedVolume )
				? Math.max( 0, Math.min( 1, requestedVolume ) )
				: config.volume,
			volumePercent: Number.isFinite( requestedVolumePercent )
				? Math.max( 0, Math.min( 100, requestedVolumePercent ) )
				: 100,
			muted: command.muted === undefined ? config.muted : Boolean( command.muted ),
		};
		playbackId = nextPlaybackId;
		if ( resetForPlayback ) {

			advanced = false;
			startApplied = false;
			readySent = false;

		}
		applyAudioPreferences();
		loadMedia();
		if ( video ) {

			applyStart( resetForPlayback );
			announceVideoReady();
			maybePlay();

		}
		emitState( true );
		return;

	}
	if ( command.type === 'play' ) {

		advanced = false;
		video?.play().catch( error => send( 'playback-error', {
			message: error?.message || String( error ),
		} ) );
		return;

	}
	if ( command.type === 'pause' ) {

		video?.pause();
		return;

	}
	if ( command.type === 'mute' ) {

		config.muted = Boolean( command.muted );
		if ( ! config.muted && config.volume === 0 ) config.volume = 0.65;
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

		const percent = Number( command.volumePercent );
		config.volumePercent = Number.isFinite( percent )
			? Math.max( 0, Math.min( 100, percent ) )
			: 100;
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

	}

} );

if ( document.readyState === 'loading' ) document.addEventListener( 'DOMContentLoaded', boot, { once: true } );
else boot();
