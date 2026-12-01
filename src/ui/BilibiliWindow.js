import { bilibiliDefaultSource, bilibiliSortValue, EMPTY_BILIBILI_CONFIG, findBilibiliVideoSource, stableBilibiliSort } from './BilibiliConfig.js';

const FALLBACK_BVID = 'BV1EZM96kEoa';
const BVID_RE = /BV[0-9A-Za-z]+/;
const ELECTRON_EVENT_CHANNEL = 'tidewater-bilibili:event';
const ELECTRON_COMMAND_CHANNEL = 'tidewater-bilibili:command';
const VIDEO_TITLE_MAX_LENGTH = 120;
const MAX_WIDTH_TIER = 4;

const metadataCache = new Map();

export function normalizeBilibiliVideoTitle( value ) {

	return Array.from( String( value ?? '' )
		.replace( /[\u0000-\u001f\u007f]+/g, ' ' )
		.replace( /\s+/g, ' ' )
		.trim() )
		.slice( 0, VIDEO_TITLE_MAX_LENGTH )
		.join( '' );

}

export function parseMediaTime( value ) {

	if ( typeof value === 'number' ) return Number.isFinite( value ) && value >= 0 ? value : null;
	const text = String( value ?? '' ).trim();
	if ( ! text ) return null;
	if ( /^\d+(?:\.\d+)?$/.test( text ) ) return Number( text );
	if ( ! /^\d+(?::\d+){1,2}$/.test( text ) ) return null;
	const parts = text.split( ':' ).map( Number );
	return parts.reduce( ( total, part ) => total * 60 + part, 0 );

}

export function bilibiliPlayerUrl( bvid = FALLBACK_BVID, page = 1, { autoplay = false, startSeconds = 0 } = {} ) {

	const params = new URLSearchParams( {
		isOutside: 'true',
		bvid,
		p: String( page ),
		autoplay: autoplay ? '1' : '0',
		danmaku: '0',
		hideCoverInfo: '1',
		high_quality: '1',
	} );
	if ( startSeconds > 0 ) params.set( 't', String( startSeconds ) );
	return `https://player.bilibili.com/player.html?${ params }`;

}

export function bilibiliVideoPageUrl( bvid = FALLBACK_BVID, page = 1, { startSeconds = 0 } = {} ) {

	const url = new URL( `https://www.bilibili.com/video/${ encodeURIComponent( bvid ) }/` );
	url.searchParams.set( 'p', String( Math.max( 1, Math.trunc( Number( page ) || 1 ) ) ) );
	if ( startSeconds > 0 ) url.searchParams.set( 't', String( startSeconds ) );
	return url.href;

}

function formatPlaybackTime( value, showHours = false ) {

	if ( ! Number.isFinite( value ) || value < 0 ) return '--:--';
	const seconds = Math.floor( value );
	const hours = Math.floor( seconds / 3600 );
	const minutes = Math.floor( seconds % 3600 / 60 );
	const rest = seconds % 60;
	return hours > 0 || showHours
		? `${ String( hours ).padStart( 2, '0' ) }:${ String( minutes ).padStart( 2, '0' ) }:${ String( rest ).padStart( 2, '0' ) }`
		: `${ minutes }:${ String( rest ).padStart( 2, '0' ) }`;

}

function qualityLabelFromHeight( value ) {

	const height = Number( value );
	if ( ! Number.isFinite( height ) || height <= 0 ) return '--';
	if ( height >= 2160 ) return '4K';
	if ( height >= 1440 ) return '2K';
	if ( height >= 1080 ) return '1080P';
	if ( height >= 720 ) return '720P';
	if ( height >= 480 ) return '480P';
	return '360P';

}

function qualityLabelFromQuality( value ) {

	const qn = Number( value );
	if ( qn >= 80 ) return '1080P';
	if ( qn >= 64 ) return '720P';
	if ( qn >= 32 ) return '480P';
	if ( qn >= 16 ) return '360P';
	return '--';

}

function pageFromUrl( value ) {

	if ( ! value ) return null;
	try {

		const page = Number( new URL( value, 'https://www.bilibili.com' ).searchParams.get( 'p' ) );
		return Number.isSafeInteger( page ) && page > 0 ? page : null;

	} catch {

		return null;

	}

}

function normalizeParts( parts = [] ) {

	const result = new Map();
	for ( let i = 0; i < parts.length; i ++ ) {

		const raw = parts[ i ];
		const page = Number( typeof raw === 'object' ? raw.page : i + 1 );
		if ( ! Number.isSafeInteger( page ) || page < 1 ) continue;
		const title = String( typeof raw === 'object' ? raw.title ?? raw.part ?? '' : raw ).trim() || `第 ${ page } P`;
		result.set( page, {
			title,
			durationSeconds: Number( typeof raw === 'object' ? raw.durationSeconds ?? raw.duration : 0 ) || 0,
		} );

	}
	return result;

}

function normalizeItems( items, fallbackBvid, fallbackSort ) {

	const result = [];
	for ( let i = 0; i < items.length; i ++ ) {

		const raw = items[ i ] || {};
		const value = typeof raw === 'string' ? { title: raw } : raw;
		const bvid = String( value.bvid || value.url || '' ).match( BVID_RE )?.[ 0 ] || fallbackBvid;
		const page = Number( value.page ?? value.p ?? 1 );
		if ( ! Number.isSafeInteger( page ) || page < 1 ) continue;
		result.push( {
			bvid,
			page,
			title: String( value.title || value.part || '' ).trim(),
			durationSeconds: Number( value.durationSeconds ?? value.duration ) || 0,
			startSeconds: parseMediaTime( value.startSeconds ?? value.start ) ?? 0,
			endSeconds: parseMediaTime( value.endSeconds ?? value.end ),
			sort: bilibiliSortValue( value.sort, fallbackSort ),
		} );

	}
	return result;

}

function normalizeSource( input, sources, defaultSource ) {

	const source = typeof input === 'string'
		? findBilibiliVideoSource( input, sources )
		: input || defaultSource || sources[ 0 ] || { url: FALLBACK_BVID };
	const selectorPage = typeof input === 'string' ? pageFromUrl( input ) : null;
	const bvid = source.bvid || source.url?.match?.( BVID_RE )?.[ 0 ] || String( source.url || '' ).match( BVID_RE )?.[ 0 ] || FALLBACK_BVID;
	const parts = normalizeParts( source.parts );
	const requestedPage = selectorPage ?? pageFromUrl( source.url ) ?? Number( source.startPage ) ?? 1;
	const startPage = Math.max( 1, Number.isSafeInteger( requestedPage ) ? requestedPage : 1 );
	const configured = Array.isArray( source.items ) && source.items.length
		? normalizeItems( source.items, bvid, source.sort )
		: parts.size
			? normalizeItems( [ ...parts ].map( ( [ page, part ] ) => ( { bvid, page, title: part.title } ) ), bvid, source.sort )
			: [];
	const autoItems = configured.length === 0;
	const items = autoItems
		? [ {
			bvid,
			page: startPage,
			title: source.title || '',
			durationSeconds: 0,
			startSeconds: parseMediaTime( source.startSeconds ?? source.start ) ?? 0,
			endSeconds: parseMediaTime( source.endSeconds ?? source.end ),
			sort: bilibiliSortValue( source.sort ),
		} ]
		: stableBilibiliSort( configured, ( item ) => item.sort );
	let startIndex = Number.isSafeInteger( Number( source.startIndex ) ) ? Number( source.startIndex ) : null;
	if ( startIndex === null ) {

		const match = items.findIndex( ( item ) => item.bvid === bvid && item.page === startPage );
		startIndex = match >= 0 ? match : 0;

	}
	startIndex = Math.min( items.length - 1, Math.max( 0, startIndex ) );
	const titleByPart = new Map( parts );
	for ( const item of items ) if ( item.bvid === bvid && ! titleByPart.has( item.page ) ) titleByPart.set( item.page, { title: item.title, durationSeconds: item.durationSeconds } );
	return {
		id: source.id || bvid,
		title: source.title || '',
		url: source.url || bvid,
		bvid,
		startPage,
		parts: titleByPart,
		items,
		startIndex,
		autoItems,
		totalPages: items.length,
	};

}

export function bilibiliVideoPlaylist( sources = [] ) {

	const entries = [];
	for ( let sourceIndex = 0; sourceIndex < sources.length; sourceIndex ++ ) {

		const source = sources[ sourceIndex ];
		const sourceBvid = source.bvid || source.url?.match( BVID_RE )?.[ 0 ] || FALLBACK_BVID;
		const sourceItems = source.items?.length
			? source.items
			: source.parts?.length
				? source.parts
				: [ {
					bvid: sourceBvid,
					page: pageFromUrl( source.url ) ?? source.startPage ?? 1,
					title: source.title || '',
					start: source.startSeconds ?? source.start,
					end: source.endSeconds ?? source.end,
				} ];
		const sortedItems = stableBilibiliSort( sourceItems, ( raw ) => bilibiliSortValue( raw?.sort, source.sort ) );
		const sourceKey = source.id || sourceBvid || source.url || String( sourceIndex );
		for ( let itemIndex = 0; itemIndex < sortedItems.length; itemIndex ++ ) {

			const raw = sortedItems[ itemIndex ];
			const value = typeof raw === 'string' ? { title: raw } : raw || {};
			const bvid = String( value.bvid || value.url || '' ).match( BVID_RE )?.[ 0 ] || sourceBvid;
			const page = Math.max( 1, Number( value.page ?? value.p ?? source.startPage ) || 1 );
			const title = String( value.title || value.part || source.title || bvid || `视频 ${ itemIndex + 1 }` );
			entries.push( {
				source,
				sourceIndex,
				sourceBvid,
				sourceKey,
				raw,
				itemIndex,
				bvid,
				page,
				title,
				sort: bilibiliSortValue( value.sort, source.sort ),
				startSeconds: parseMediaTime( value.startSeconds ?? value.start ?? source.startSeconds ?? source.start ) ?? 0,
				endSeconds: parseMediaTime( value.endSeconds ?? value.end ?? source.endSeconds ?? source.end ),
			} );

		}

	}
	return stableBilibiliSort( entries, ( entry ) => entry.sort );

}

// A small, mouse-operated Bilibili player below the minimap. It deliberately lives outside the
// gameplay HUD and never reads game keyboard state, so pause, photo mode and HUD isolation cannot
// disable its controls. SessionControls moves it above its scrim while the game is paused.
export class BilibiliWindow {

	constructor( host, { config = EMPTY_BILIBILI_CONFIG, source = null } = {} ) {

		this.host = host;
		this.config = config;
		this.sources = config.sources || [];
		this.defaultSource = bilibiliDefaultSource( config );
		this.parts = new Map();
		this.items = [];
		this.playlist = bilibiliVideoPlaylist( this.sources );
		this.itemIndex = 0;
		this.page = 1;
		this.totalPages = 1;
		this._autoItems = false;
		this._loaded = false;
		this._metadataController = null;
		this._endTimer = null;
		this._mini = false;
		this._wide = false;
		this._widthTier = 2;
		this._curtainPointerId = null;
		this._curtainHeightPercent = 9;
		this._progressInteraction = null;
		this._progressHoverRatio = null;
		this._keyboardActive = false;
		this._browserTvFullscreen = false;
		this.onItemChange = null;
		this.onVideoTitleChange = null;
		this.onTvFullscreenChange = null;
		this.onDisplayStateChange = null;
		this.onInteract = null;
		this._announcedVideoTitle = null;
		this._electron = Boolean( globalThis.tidewaterElectron?.isElectron );
		this._autoplay = false;
		this._advancing = false;
		this._playbackId = 0;
		this._frameReady = false;
		this._invalidSkipBlockedUntil = 0;
		this._invalidSkips = 0;
		this._qualityRequestKey = null;
		this._qualityPending = null;
		this._qualityRequestId = 0;
		this._qualityStatusTimer = 0;
		this._selectedQuality = null;
		this._danmakuPlaybackId = null;
		this._scrubbing = false;
		this._scrubValue = null;
		this._seekTarget = null;
		this._seekTargetUntil = 0;
		this._loggedIn = false;
		this._preferredQuality = 80;
		this._mutedOverride = null;
		this._volumeOverride = null;
		this._volumeTimer = 0;
		this._unsubscribeInvalidVideo = globalThis.tidewaterElectron?.onBilibiliInvalidVideo?.(
			( message ) => this._handleBilibiliInvalidVideo( message ),
		);
		this._playback = {
			currentTime: 0,
			duration: null,
			paused: true,
			width: 0,
			height: 0,
			muted: false,
			volume: 1,
		};

		this.el = document.createElement( 'section' );
		this.el.className = 'gm-bili-window tw-interactive';
		this.el.classList.toggle( 'is-electron', this._electron );
		this.el.dataset.pauseExempt = '';
		this.el.hidden = true;
		this.el.tabIndex = - 1;
		this.el.setAttribute( 'role', 'group' );
		this.el.setAttribute( 'aria-label', '哔哩哔哩视频小窗' );
		this.el.innerHTML = `
			<span class="gm-bili-antenna is-left" aria-hidden="true"></span>
			<span class="gm-bili-antenna is-right" aria-hidden="true"></span>
			<div class="gm-bili-tv">
				<div class="gm-bili-screen">
					<div class="gm-bili-placeholder" role="status" aria-label="加载中">
						<svg class="gm-bili-loading-mark" viewBox="0 0 30 22" aria-hidden="true">
							<rect class="is-one" x="2" y="11" width="4" height="8" rx="2"/>
							<rect class="is-two" x="9" y="6" width="4" height="13" rx="2"/>
							<rect class="is-three" x="16" y="9" width="4" height="10" rx="2"/>
							<circle cx="25" cy="7" r="2.5"/>
						</svg>
					</div>
					${ this._electron ? '' : `<iframe
						class="gm-bili-frame"
						aria-label="哔哩哔哩视频"
						allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
						allowfullscreen
						loading="eager"
						referrerpolicy="strict-origin-when-cross-origin"
					></iframe>` }
				</div>
				<div class="gm-bili-curtain">
					<div class="gm-bili-curtain-handle" role="slider" aria-label="视频幕帘高度" aria-orientation="horizontal" aria-valuemin="0" aria-valuemax="80" aria-valuenow="9" tabindex="-1"></div>
				</div>
				<div class="gm-bili-controls" aria-label="视频播放控制">
					<input class="gm-bili-progress" type="range" min="0" max="1" step="0.1" value="0" tabindex="-1" aria-label="视频进度">
					<div class="gm-bili-progress-tooltip" aria-hidden="true"></div>
					<div class="gm-bili-transport">
						<button class="gm-bili-icon-button is-previous" type="button" tabindex="-1" aria-label="上一集">
							<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4h2v12H4Zm3 6 8-6v12Z"/></svg>
						</button>
						<button class="gm-bili-icon-button is-play" type="button" tabindex="-1" aria-label="播放">
							<svg class="gm-bili-play-svg" viewBox="0 0 20 20" aria-hidden="true">
								<path class="gm-bili-icon-play" d="M6.2 4.2 15 10l-8.8 5.8Z"/>
								<path class="gm-bili-icon-pause" d="M5 4.2h3.2v11.6H5Zm6.8 0H15v11.6h-3.2Z"/>
							</svg>
						</button>
						<button class="gm-bili-icon-button is-next" type="button" tabindex="-1" aria-label="下一集">
							<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M14 4h2v12h-2ZM4 4l9 6-9 6Z"/></svg>
						</button>
						<output class="gm-bili-time">--:-- / --:--</output>
					</div>
					<div class="gm-bili-actions">
						<div class="gm-bili-quality">
							<span class="gm-bili-quality-status" role="status" aria-live="polite" hidden></span>
							<button class="gm-bili-quality-button" type="button" tabindex="-1" aria-label="视频清晰度" aria-haspopup="menu" aria-expanded="false">
								<span class="gm-bili-quality-current">--</span>
							</button>
							<div class="gm-bili-quality-menu" role="menu" hidden>
								<button type="button" tabindex="-1" role="menuitem" data-quality="80"><span>1080P</span><span class="gm-bili-quality-login">登录</span></button>
								<button type="button" tabindex="-1" role="menuitem" data-quality="64"><span>720P</span><span class="gm-bili-quality-login">登录</span></button>
								<button type="button" tabindex="-1" role="menuitem" data-quality="32"><span>480P</span></button>
								<button type="button" tabindex="-1" role="menuitem" data-quality="16"><span>360P</span></button>
							</div>
						</div>
						<div class="gm-bili-volume-control">
							<button class="gm-bili-icon-button is-volume" type="button" tabindex="-1" aria-label="静音">
								<svg class="gm-bili-volume-svg" viewBox="0 0 24 24" aria-hidden="true">
									<path class="gm-bili-volume-speaker" d="M11 5 6.5 9H3.5v6h3L11 19z"/>
									<path class="gm-bili-volume-waves" d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>
									<path class="gm-bili-volume-slash" d="m15 9 5 6m0-6-5 6"/>
								</svg>
							</button>
							<div class="gm-bili-volume-popover">
								<output class="gm-bili-volume-value">100</output>
								<input class="gm-bili-volume-slider" type="range" min="0" max="100" step="1" value="100" tabindex="-1" aria-label="音量">
							</div>
						</div>
						<button class="gm-bili-icon-button is-fullscreen" type="button" tabindex="-1" aria-label="全屏">
							<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" fill="none"/></svg>
						</button>
					</div>
				</div>
				<div class="gm-bili-progress-edge">
					<input class="gm-bili-edge-progress" type="range" min="0" max="1" step="0.1" value="0" tabindex="-1" aria-label="视频进度">
					<span class="gm-bili-progress-rail" aria-hidden="true"></span>
					<span class="gm-bili-progress-fill" aria-hidden="true"></span>
				</div>
				<span class="gm-bili-title" aria-live="polite"></span>
				<span class="gm-bili-glint" aria-hidden="true"></span>
			</div>
			<span class="gm-bili-foot is-left" aria-hidden="true"></span>
			<span class="gm-bili-foot is-right" aria-hidden="true"></span>
			<img class="gm-bili-mini-logo" src="/images/ui/bilibili-tv.png" alt="哔哩哔哩小电视" draggable="false">`;

		this.screen = this.el.querySelector( '.gm-bili-screen' );
		this.iframe = this._electron ? this._createWebview() : this.el.querySelector( 'iframe' );
		if ( this._electron ) this.screen.append( this.iframe );
		this.titleLabel = this.el.querySelector( '.gm-bili-title' );
		this.curtain = this.el.querySelector( '.gm-bili-curtain' );
		this.curtainHandle = this.el.querySelector( '.gm-bili-curtain-handle' );
		this.previousButton = this.el.querySelector( '.is-previous' );
		this.nextButton = this.el.querySelector( '.is-next' );
		this._bindElectronControls();
		this._bindCurtain();
		this._bindIframe( this.iframe );
		this._onDocumentPointerDown = ( event ) => {

			const inside = this.el.contains( event.target );
			this._setKeyboardActive( inside );
			if ( inside ) this._emitInteract( event );

		};
		document.addEventListener( 'pointerdown', this._onDocumentPointerDown, true );
		this._onShortcut = ( event ) => {

			if ( event.isComposing || this.el.hidden ) return;
			const plainShortcut = ! event.ctrlKey && ! event.metaKey && ! event.altKey;
			const toggleFullscreenKey = this._keyboardActive && ! this._mini
				&& event.ctrlKey && ! event.shiftKey && ! event.metaKey && ! event.altKey
				&& ( event.code === 'KeyH' || String( event.key || '' ).toLowerCase() === 'h' );
			const exitFullscreenKey = this._keyboardActive && ! this._mini && plainShortcut
				&& ( event.code === 'Escape' || event.key === 'Escape' )
				&& this.el.classList.contains( 'is-tv-fullscreen' );
			if ( toggleFullscreenKey || exitFullscreenKey ) {

				event.preventDefault();
				event.stopImmediatePropagation();
				if ( ! event.repeat ) {

					if ( toggleFullscreenKey ) this.toggleTvFullscreen();
					else this.exitTvFullscreen();

				}
				return;

			}
			if ( ! plainShortcut || this._mini ) return;
			const seekBackKey = event.code === 'ArrowLeft' || event.key === 'ArrowLeft';
			const seekForwardKey = event.code === 'ArrowRight' || event.key === 'ArrowRight';
			const volumeUpKey = event.code === 'ArrowUp' || event.key === 'ArrowUp';
			const volumeDownKey = event.code === 'ArrowDown' || event.key === 'ArrowDown';
			const togglePlayKey = event.code === 'Space' || event.key === ' ';
			const playerShortcut = this._keyboardActive && ! this._mini
				&& ( seekBackKey || seekForwardKey || volumeUpKey || volumeDownKey || togglePlayKey );
			if ( event.target?.closest?.( 'input, textarea, select, [contenteditable="true"]' ) && ! playerShortcut ) return;
			const nextKey = event.code === 'BracketRight' || event.key === ']';
			if ( ! nextKey && ! playerShortcut ) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			if ( playerShortcut ) {

				if ( seekBackKey || seekForwardKey ) this.seekRelative( seekBackKey ? - 5 : 5 );
				else if ( volumeUpKey || volumeDownKey ) this.adjustVolumeBy( volumeUpKey ? 10 : - 10 );
				else if ( togglePlayKey && ! event.repeat ) this.togglePlayback();
				return;

			}
			if ( event.repeat ) return;
			if ( nextKey ) this.nextPage();

		};
		window.addEventListener( 'keydown', this._onShortcut, true );
		this._onWindowBlur = () => this._setKeyboardActive( false );
		window.addEventListener( 'blur', this._onWindowBlur );
		this.nextButton.addEventListener( 'click', () => this.nextPage() );
		this.previousButton.addEventListener( 'click', () => this.previousPage() );
		this.el.addEventListener( 'click', () => {

			if ( this._mini ) this.resumeFromMini();

		} );

		// The iframe owns pointer input inside the screen. This also keeps clicks on its TV-shaped
		// border, antennae and feet away from the game canvas underneath.
		for ( const type of [ 'pointerdown', 'mousedown', 'click', 'dblclick', 'wheel', 'touchstart' ] ) {

			this.el.addEventListener( type, ( event ) => event.stopPropagation(), { passive: true } );

		}
		this.el.addEventListener( 'contextmenu', ( event ) => {

			event.stopPropagation();
			event.preventDefault();

		} );

		host.append( this.el );
		this.setSource( source || this.defaultSource );

	}

	_createWebview() {

		const frame = document.createElement( 'webview' );
		frame.className = 'gm-bili-frame';
		frame.setAttribute( 'partition', 'persist:tidewater-bilibili' );
		frame.setAttribute( 'webpreferences', 'contextIsolation=yes,sandbox=yes,nodeIntegration=no' );
		frame.setAttribute( 'allowfullscreen', '' );
		frame.setAttribute( 'aria-label', '哔哩哔哩原视频页' );
		return frame;

	}

	_bindCurtain() {

		if ( ! this.curtain || ! this.curtainHandle ) return;
		const finish = ( event ) => {

			if ( event.pointerId !== this._curtainPointerId ) return;
			this._curtainPointerId = null;
			this.el.classList.remove( 'is-curtain-dragging' );
			if ( this.curtainHandle.hasPointerCapture?.( event.pointerId ) ) {

				this.curtainHandle.releasePointerCapture( event.pointerId );

			}

		};
		this.curtainHandle.addEventListener( 'pointerdown', ( event ) => {

			if ( event.button !== 0 ) return;
			event.preventDefault();
			event.stopPropagation();
			this._curtainPointerId = event.pointerId;
			this.el.classList.add( 'is-curtain-dragging' );
			this.curtainHandle.setPointerCapture?.( event.pointerId );
			this._setCurtainFromPointer( event.clientY );

		} );
		this.curtainHandle.addEventListener( 'pointermove', ( event ) => {

			if ( event.pointerId !== this._curtainPointerId ) return;
			event.preventDefault();
			this._setCurtainFromPointer( event.clientY );

		} );
		this.curtainHandle.addEventListener( 'pointerup', finish );
		this.curtainHandle.addEventListener( 'pointercancel', finish );

	}

	_setCurtainFromPointer( clientY ) {

		const tv = this.el.querySelector( '.gm-bili-tv' );
		const rect = tv?.getBoundingClientRect();
		if ( ! rect?.height ) return false;
		const percent = Math.max( 0, Math.min( 80, ( clientY - rect.top ) / rect.height * 100 ) );
		return this.setCurtainHeight( percent );

	}

	setCurtainHeight( percent ) {

		percent = Math.max( 0, Math.min( 80, Number( percent ) || 0 ) );
		this._curtainHeightPercent = percent;
		this.curtain.style.setProperty( '--gm-bili-curtain-height', `${ percent.toFixed( 2 )}%` );
		this.curtainHandle.setAttribute( 'aria-valuenow', percent.toFixed( 1 ) );
		return percent;

	}

	_bindElectronControls() {

		if ( ! this._electron ) return;
		this.controls = this.el.querySelector( '.gm-bili-controls' );
		this.playButton = this.el.querySelector( '.is-play' );
		this.progress = this.el.querySelector( '.gm-bili-progress' );
		this.progressTooltip = this.el.querySelector( '.gm-bili-progress-tooltip' );
		this.edgeProgress = this.el.querySelector( '.gm-bili-edge-progress' );
		this.progressEdge = this.el.querySelector( '.gm-bili-progress-edge' );
		this.timeLabel = this.el.querySelector( '.gm-bili-time' );
		this.qualityControl = this.el.querySelector( '.gm-bili-quality' );
		this.qualityButton = this.el.querySelector( '.gm-bili-quality-button' );
		this.qualityCurrent = this.el.querySelector( '.gm-bili-quality-current' );
		this.qualityStatus = this.el.querySelector( '.gm-bili-quality-status' );
		this.qualityMenu = this.el.querySelector( '.gm-bili-quality-menu' );
		this.qualityItems = [ ...this.qualityMenu.querySelectorAll( '[data-quality]' ) ];
		this.volumeControl = this.el.querySelector( '.gm-bili-volume-control' );
		this.volumeButton = this.el.querySelector( '.is-volume' );
		this.volumeSlider = this.el.querySelector( '.gm-bili-volume-slider' );
		this.volumeValue = this.el.querySelector( '.gm-bili-volume-value' );
		this.fullscreenButton = this.el.querySelector( '.is-fullscreen' );
		this.playButton.addEventListener( 'click', () => {

			this._sendCommand( { type: this._playback.paused ? 'play' : 'pause' } );

		} );
		this._bindProgressInput( this.progress );
		this._bindProgressInput( this.edgeProgress );
		const showProgressTooltip = ( event ) => this._showProgressTooltip( event.clientX );
		this.progress.addEventListener( 'pointerenter', showProgressTooltip );
		this.progress.addEventListener( 'pointermove', showProgressTooltip );
		this.progress.addEventListener( 'pointerdown', showProgressTooltip );
		this.progress.addEventListener( 'pointerleave', () => this._hideProgressTooltip() );
		this.qualityButton.addEventListener( 'click', () => this._setQualityMenuOpen( this.qualityMenu.hidden ) );
		for ( const item of this.qualityItems ) {

			item.addEventListener( 'click', () => void this._chooseQuality( Number( item.dataset.quality ) ) );

		}
		this.volumeButton.addEventListener( 'click', () => {

			void this._setElectronMuted( ! this._playback.muted );

		} );
		this.volumeSlider.addEventListener( 'input', () => {

			this.setVolumePercent( Number( this.volumeSlider.value ) || 0 );

		} );
		this.fullscreenButton.addEventListener( 'click', () => {

			if ( this._electron ) {

				this.toggleTvFullscreen();
				return;

			}
			const tv = this.el.querySelector( '.gm-bili-tv' );
			if ( document.fullscreenElement ) void document.exitFullscreen();
			else void tv.requestFullscreen?.();

		} );
		if ( ! this._electron ) document.addEventListener( 'fullscreenchange', () => {

			const fullscreen = document.fullscreenElement === this.el.querySelector( '.gm-bili-tv' );
			this.fullscreenButton.setAttribute( 'aria-label', fullscreen ? '退出全屏' : '全屏' );
			if ( fullscreen !== this._browserTvFullscreen ) {

				this._browserTvFullscreen = fullscreen;
				this.onTvFullscreenChange?.( fullscreen );

			}

		} );
		this._onQualityOutside = ( event ) => {

			if ( ! this.qualityControl.contains( event.target ) ) this._setQualityMenuOpen( false );

		};
		document.addEventListener( 'pointerdown', this._onQualityOutside, true );
		void this._refreshLoginState();
		this._syncPlaybackControls();

	}

	_bindProgressInput( input ) {

		const beginProgressInteraction = ( event ) => {

			this._progressInteraction = {
				input,
				pointerId: event.type === 'pointerdown' ? event.pointerId : null,
				startX: event.clientX,
				startY: event.clientY,
				moved: false,
			};

		};
		input.addEventListener( 'pointerdown', beginProgressInteraction );
		input.addEventListener( 'mousedown', beginProgressInteraction );
		input.addEventListener( 'input', () => {

			const relative = Math.max( 0, Number( input.value ) || 0 );
			const timeline = this._controlTimeline( relative );
			this._scrubbing = true;
			this._scrubValue = relative;
			this._seekTarget = timeline.start + relative;
			this.timeLabel.textContent = `${ formatPlaybackTime( relative, timeline.duration >= 3600 ) } / ${ formatPlaybackTime( timeline.duration, timeline.duration >= 3600 ) }`;
			this.progress.style.setProperty( '--gm-bili-progress', `${ timeline.duration ? Math.min( 100, relative / timeline.duration * 100 ) : 0 }%` );
			this.progressEdge.style.setProperty( '--gm-bili-progress', `${ timeline.duration ? Math.min( 100, relative / timeline.duration * 100 ) : 0 }%` );
			if ( input === this.progress && timeline.duration
				&& ( this._progressInteraction?.input === input || this.progressTooltip.classList.contains( 'is-visible' ) ) ) {

				this._renderProgressTooltip( Math.min( 1, relative / timeline.duration ) );

			}

		} );
		window.addEventListener( 'pointermove', ( event ) => {

			const interaction = this._progressInteraction;
			if ( interaction?.input !== input || interaction.pointerId !== event.pointerId ) return;
			if ( Math.abs( event.clientX - interaction.startX ) > 2 || Math.abs( event.clientY - interaction.startY ) > 2 ) {

				interaction.moved = true;

			}

		}, true );
		window.addEventListener( 'mousemove', ( event ) => {

			const interaction = this._progressInteraction;
			if ( interaction?.input !== input || ! ( event.buttons & 1 ) ) return;
			if ( Math.abs( event.clientX - interaction.startX ) > 2 || Math.abs( event.clientY - interaction.startY ) > 2 ) {

				interaction.moved = true;

			}

		}, true );
		input.addEventListener( 'change', () => {

			const relative = Math.max( 0, Number( input.value ) || 0 );
			const timeline = this._controlTimeline( relative );
			this._progressInteraction = null;
			if ( input === this.progress && timeline.duration && this.progressTooltip.classList.contains( 'is-visible' ) ) {

				this._renderProgressTooltip( relative / timeline.duration );

			}
			let target = timeline.start + Math.min( timeline.duration ?? relative, relative );
			if ( Number.isFinite( timeline.duration ) && relative >= timeline.duration - 0.18 ) {

				target = timeline.start + Math.max( 0, timeline.duration - 0.2 );

			}
			this._scrubbing = false;
			this._scrubValue = null;
			this._seekTarget = target;
			this._seekTargetUntil = performance.now() + 1500;
			this._sendCommand( { type: 'seek', time: target, allowAdvance: false } );

		} );

	}

	_setKeyboardActive( active ) {

		this._keyboardActive = Boolean( active );
		this.el.classList.toggle( 'is-player-active', this._keyboardActive );

	}

	_emitInteract( event ) {

		try {

			this.onInteract?.( event );

		} catch ( error ) {

			console.error( 'Bilibili interaction listener failed', error );

		}

	}

	_showProgressTooltip( clientX ) {

		const rect = this.progress.getBoundingClientRect();
		const timeline = this._controlTimeline();
		if ( ! rect.width || ! Number.isFinite( timeline.duration ) ) {

			this._hideProgressTooltip();
			return false;

		}
		const thumbWidth = rect.height / 11 * 7;
		const usableWidth = Math.max( 1, rect.width - thumbWidth );
		const ratio = Math.max( 0, Math.min( 1, ( clientX - rect.left - thumbWidth / 2 ) / usableWidth ) );
		this._renderProgressTooltip( ratio );
		return true;

	}

	_renderProgressTooltip( ratio ) {

		const rect = this.progress.getBoundingClientRect();
		const timeline = this._controlTimeline();
		if ( ! rect.width || ! Number.isFinite( timeline.duration ) ) return false;
		this._progressHoverRatio = Math.max( 0, Math.min( 1, Number( ratio ) || 0 ) );
		const relative = timeline.duration * this._progressHoverRatio;
		this.progressTooltip.textContent = formatPlaybackTime( relative, timeline.duration >= 3600 );
		this.progressTooltip.classList.add( 'is-visible' );
		const half = this.progressTooltip.offsetWidth / 2;
		const thumbWidth = rect.height / 11 * 7;
		const trackX = thumbWidth / 2 + ( rect.width - thumbWidth ) * this._progressHoverRatio;
		const x = Math.max( half + 2, Math.min( rect.width - half - 2, trackX ) );
		this.progressTooltip.style.left = `${ x }px`;
		return true;

	}

	_hideProgressTooltip() {

		this._progressHoverRatio = null;
		this.progressTooltip?.classList.remove( 'is-visible' );

	}

	seekRelative( seconds ) {

		const timeline = this._controlTimeline();
		if ( ! Number.isFinite( timeline.duration ) ) return false;
		const relative = Math.max( 0, Math.min( timeline.duration, timeline.current + Number( seconds || 0 ) ) );
		const target = timeline.start + relative;
		this._scrubbing = false;
		this._scrubValue = null;
		this._seekTarget = target;
		this._seekTargetUntil = performance.now() + 1500;
		this._sendCommand( { type: 'seek', time: target, allowAdvance: false } );
		this._syncPlaybackControls();
		return true;

	}

	adjustVolumeBy( delta ) {

		const current = Math.round( this._playback.volume * 100 );
		this.setVolumePercent( current + Number( delta || 0 ) );

	}

	setVolumePercent( value ) {

		const percent = Math.max( 0, Math.min( 100, Number( value ) || 0 ) );
		this._playback.volume = percent / 100;
		this._volumeOverride = percent / 100;
		if ( percent > 0 ) {

			this._playback.muted = false;
			this._mutedOverride = false;

		}
		this._syncPlaybackControls();
		clearTimeout( this._volumeTimer );
		this._volumeTimer = setTimeout( () => void this._setElectronVolume( percent ), 45 );

	}

	togglePlayback() {

		const paused = ! this._playback.paused;
		if ( ! this._sendCommand( { type: paused ? 'pause' : 'play' } ) ) return false;
		this._playback.paused = paused;
		this._syncPlaybackControls();
		return true;

	}

	async _refreshLoginState() {

		try {

			const loggedIn = await globalThis.tidewaterElectron?.getBilibiliLoginStatus?.();
			this._setLoginState( Boolean( loggedIn ) );

		} catch {}

	}

	toggleTvFullscreen( force ) {

		if ( ! this._electron ) return false;
		const fullscreen = force === undefined ? ! this.el.classList.contains( 'is-tv-fullscreen' ) : Boolean( force );
		if ( this.el.classList.contains( 'is-tv-fullscreen' ) === fullscreen ) return fullscreen;
		this.el.classList.toggle( 'is-tv-fullscreen', fullscreen );
		this.fullscreenButton.setAttribute( 'aria-label', fullscreen ? '退出全屏' : '全屏' );
		globalThis.tidewaterElectron?.setBilibiliTvFullscreen?.( fullscreen );
		this._emitDisplayState();
		this.onTvFullscreenChange?.( fullscreen );
		return fullscreen;

	}

	exitTvFullscreen() {

		return this.toggleTvFullscreen( false );

	}

	_setLoginState( loggedIn ) {

		this._loggedIn = loggedIn;
		this.el.classList.toggle( 'is-bili-logged-in', loggedIn );
		this._renderQualityMenu();

	}

	_setQualityMenuOpen( open ) {

		if ( ! this.qualityMenu || ! this.qualityButton ) return;
		this.qualityMenu.hidden = ! open;
		this.qualityButton.setAttribute( 'aria-expanded', String( open ) );
		this.qualityControl.classList.toggle( 'is-open', open );

	}

	_setQualityStatus( message, state = 'info', duration = 0 ) {

		if ( ! this.qualityStatus ) return;
		clearTimeout( this._qualityStatusTimer );
		this.qualityStatus.textContent = message;
		this.qualityStatus.dataset.state = state;
		this.qualityStatus.hidden = ! message;
		if ( message && duration > 0 ) {

			this._qualityStatusTimer = setTimeout( () => {

				this.qualityStatus.hidden = true;

			}, duration );

		}

	}

	_setQualityBusy( busy, qn = 0, announce = false ) {

		if ( ! this.qualityControl || ! this.qualityButton ) return;
		this.qualityControl.classList.toggle( 'is-switching', !! busy );
		this.qualityButton.disabled = !! busy;
		this.qualityButton.setAttribute( 'aria-busy', String( !! busy ) );
		if ( busy ) this._setQualityStatus( announce ? `正在切换至 ${ qualityLabelFromQuality( qn ) }…` : '' );

	}

	_renderQualityMenu() {

		if ( ! this.qualityItems ) return;
		const actualHeight = Number( this._playback.height ) || 0;
		const selectedQuality = Number.isFinite( this._selectedQuality )
			? this._selectedQuality : actualHeight > 0 ? this._heightToQuality( actualHeight ) : null;
		for ( const item of this.qualityItems ) {

			const qn = Number( item.dataset.quality );
			const requiresLogin = qn >= 64;
			const locked = requiresLogin && ! this._loggedIn;
			item.classList.toggle( 'is-locked', locked );
			item.querySelector( '.gm-bili-quality-login' )?.toggleAttribute( 'hidden', ! locked );
			item.classList.toggle( 'is-current', selectedQuality !== null && qn === selectedQuality );

		}

	}

	_heightToQuality( height ) {

		if ( height >= 1080 ) return 80;
		if ( height >= 720 ) return 64;
		if ( height >= 480 ) return 32;
		return 16;

	}

	async _chooseQuality( qn ) {

		this._setQualityMenuOpen( false );
		this._preferredQuality = qn;
		if ( qn >= 64 && ! this._loggedIn ) {

			this._setQualityStatus( `${ qualityLabelFromQuality( qn ) } 需要登录 · 正在打开 B站登录`, 'pending' );
			await this._openBilibiliLogin( qn );
			return;

		}
		void this._requestElectronQuality( qn );

	}

	async _openBilibiliLogin( quality = this._preferredQuality ) {

		const bridge = globalThis.tidewaterElectron;
		if ( ! bridge?.openBilibiliLogin ) return false;
		this.qualityButton.disabled = true;
		this.qualityCurrent.textContent = '登录中';
		try {

			const loggedIn = await bridge.openBilibiliLogin();
			this._setLoginState( Boolean( loggedIn ) );
			if ( loggedIn ) {

				this._setQualityStatus( `登录成功 · 正在重新加载并切换至 ${ qualityLabelFromQuality( quality ) }`, 'pending' );
				this._preferredQuality = quality;
				this._qualityRequestKey = null;
				this.iframe.src = 'about:blank';
				this._frameReady = false;
				this._loaded = false;
				this._navigate();

			} else {

				this._setQualityStatus( '未登录 · 保持当前清晰度', 'error', 6000 );

			}
			return Boolean( loggedIn );

		} finally {

			this.qualityButton.disabled = false;
			this._syncPlaybackControls();

		}

	}

	setSource( input, { reload = false, autoplay = false } = {} ) {

		const source = normalizeSource( input, this.sources, this.defaultSource );
		this.source = source;
		this.parts = new Map( source.parts );
		this.items = source.items.map( ( item ) => ( { ...item } ) );
		this._autoItems = source.autoItems;
		this.totalPages = source.totalPages;
		this._useItem( source.startIndex, { autoplay } );
		if ( reload ) {

			this.el.classList.remove( 'is-loaded' );
			this._navigate();
			void this.loadPartMetadata();

		}
		return true;

	}

	// Apply a validated JSON catalog without replacing the current webview or its playback state.
	applyVideoCatalog( config ) {

		const current = this.items[ this.itemIndex ] || null;
		const currentBvid = this.bvid || current?.bvid;
		const currentPage = this.page || current?.page;
		const liveParts = new Map( this.parts );
		this.config = config;
		this.sources = config.sources || [];
		this.defaultSource = bilibiliDefaultSource( config );
		this.playlist = bilibiliVideoPlaylist( this.sources );
		const playlistIndex = this.playlist.findIndex( entry => entry.bvid === currentBvid && entry.page === currentPage );
		if ( playlistIndex >= 0 ) {

			const entry = this.playlist[ playlistIndex ];
			const source = normalizeSource( entry.source, this.sources, this.defaultSource );
			if ( currentBvid === this.bvid ) {

				for ( const [ page, live ] of liveParts ) {

					const configured = source.parts.get( page );
					source.parts.set( page, {
						title: configured?.title || live.title,
						durationSeconds: configured?.durationSeconds || live.durationSeconds || 0,
					} );

				}
				for ( const item of source.items ) {

					const live = liveParts.get( item.page );
					if ( ! item.durationSeconds && live?.durationSeconds ) item.durationSeconds = live.durationSeconds;
					if ( ! item.title && live?.title ) item.title = live.title;

				}

			}
			this.source = source;
			this.parts = new Map( source.parts );
			this.items = source.items.map( item => ( { ...item } ) );
			this._autoItems = source.autoItems;
			this.totalPages = source.totalPages;
			this.itemIndex = Math.max( 0, this.items.findIndex( item => item.bvid === currentBvid && item.page === currentPage ) );
			if ( this._autoItems && liveParts.size ) {

				this._mergeParts( [ ...this.parts ].map( ( [ page, part ] ) => ( {
					page, title: part.title, durationSeconds: part.durationSeconds,
				} ) ) );

			} else {

				this._syncPlaybackControls();
				this._syncLabels();

			}
			this._clearItemEndTimer();
			this._scheduleItemEnd();
			this.onItemChange?.( this );
			this.announceCurrentVideoTitle();
			return true;

		}
		if ( ! current || this.el.hidden || this._mini ) {

			this.setSource( this.defaultSource );
			return true;

		}
		// If the currently playing entry was removed, keep it alive until the next explicit selection.
		this.onItemChange?.( this );
		return false;

	}

	load() {

		if ( this.iframe.getAttribute( 'src' ) === this.src ) return false;
		this.el.hidden = false;
		this.host.classList.add( 'has-bilibili-window' );
		this._navigate();
		void this.loadPartMetadata();
		this.announceCurrentVideoTitle();
		return true;

	}

	_bindIframe( frame ) {

		frame.tabIndex = - 1;
		if ( this._electron ) {

			frame.addEventListener( 'dom-ready', () => {

				if ( this.iframe !== frame ) return;
				this._frameReady = true;
				this._syncElectronConfig();

			} );
			frame.addEventListener( 'did-finish-load', () => {

				if ( this.iframe !== frame || frame.getAttribute( 'src' ) !== this.src ) return;
				this._frameReady = true;
				this._loaded = true;
				this.el.classList.add( 'is-loaded' );
				this._syncElectronConfig();

			} );
			frame.addEventListener( 'did-fail-load', ( event ) => {

				if ( this.iframe !== frame || event.errorCode === - 3 ) return;
				console.warn( `Bilibili webview failed to load (${ event.errorCode }): ${ event.errorDescription }` );

			} );
			frame.addEventListener( 'did-navigate', ( event ) => this._handleGuestNavigation( event.url ) );
			frame.addEventListener( 'did-navigate-in-page', ( event ) => this._handleGuestNavigation( event.url ) );
			frame.addEventListener( 'ipc-message', ( event ) => {

				if ( this.iframe !== frame || event.channel !== ELECTRON_EVENT_CHANNEL ) return;
				this._handleElectronMessage( event.args?.[ 0 ] );

			} );
			return;

		}
		frame.addEventListener( 'load', () => {

			if ( this.iframe !== frame || frame.getAttribute( 'src' ) !== this.src ) return;
			this._loaded = true;
			this.el.classList.add( 'is-loaded' );
			this._scheduleItemEnd();

		} );

	}

	_replaceIframe() {

		const next = this._electron ? this._createWebview() : this.iframe.cloneNode( false );
		next.removeAttribute( 'src' );
		this.iframe.replaceWith( next );
		this.iframe = next;
		this._frameReady = false;
		this._loaded = false;
		this.el.classList.remove( 'is-loaded' );
		this._bindIframe( next );
		return next;

	}

	_handleGuestNavigation( rawUrl ) {

		if ( ! this._electron || ! rawUrl || rawUrl === 'about:blank' ) return false;
		let url;
		try {

			url = new URL( rawUrl );

		} catch {

			return false;

		}
		const bvid = url.pathname.match( /\/video\/(BV[0-9A-Za-z]+)/i )?.[ 1 ];
		if ( ! bvid ) return false;
		const page = Math.max( 1, Number( url.searchParams.get( 'p' ) ) || 1 );
		if ( bvid === this.bvid && page === this.page ) return false;
		return this._advanceByConfig();

	}

	_handleBilibiliInvalidVideo() {

		if ( ! this._electron || this._mini || this.el.hidden ) return false;
		const now = performance.now();
		if ( now < this._invalidSkipBlockedUntil ) return false;
		this._invalidSkipBlockedUntil = now + 250;
		if ( this._invalidSkips >= Math.max( 1, this.playlist.length ) ) return false;
		this._invalidSkips ++;
		return this._advanceByConfig();

	}

	start( { mini = false } = {} ) {

		this.el.hidden = false;
		this.host.classList.add( 'has-bilibili-window' );
		this._mini = !! mini;
		this.el.classList.toggle( 'is-mini', this._mini );
		this.host.classList.toggle( 'has-bilibili-mini', this._mini );
		this._setWidthTierState( this._widthTier );
		this.el.classList.remove( 'is-loaded' );
		this._loaded = false;
		this._clearItemEndTimer();
		this._emitDisplayState();
		if ( this._mini ) {

			this.iframe.src = 'about:blank';
			return true;

		}
		this._navigate();
		void this.loadPartMetadata();
		this.announceCurrentVideoTitle();
		return true;

	}

	setItem( index, { autoplay = false } = {} ) {

		if ( index < 0 || index >= this.items.length ) return false;
		this._useItem( index, { autoplay } );
		this.el.classList.remove( 'is-loaded' );
		this._navigate();
		void this.loadPartMetadata();
		this.announceCurrentVideoTitle();
		return true;

	}

	setPage( page, { autoplay = false } = {} ) {

		page = Math.max( 1, Math.trunc( page ) );
		const index = this.items.findIndex( ( item ) => item.bvid === this.bvid && item.page === page );
		return index >= 0 ? this.setItem( index, { autoplay } ) : false;

	}

	nextPage() {

		if ( this._mini ) return false;
		return this._movePlaylist( 1 );

	}

	previousPage() {

		if ( this._mini ) return false;
		return this._movePlaylist( -1 );

	}

	_playlistIndex() {

		const sourceKey = this.source?.id || this.source?.bvid || this.source?.url;
		return this.playlist.findIndex( ( entry ) => entry.sourceKey === sourceKey && entry.itemIndex === this.itemIndex );

	}

	_movePlaylist( offset ) {

		const index = this._playlistIndex();
		const length = this.playlist.length;
		if ( index < 0 || length <= 1 ) return false;
		const entry = this.playlist[ ( index + offset + length ) % length ];
		this.selectSource( entry.source, { autoplay: true, itemIndex: entry.itemIndex } );
		return true;

	}

	selectSource( input, { autoplay = true, itemIndex = null } = {} ) {

		this.setSource( input );
		if ( Number.isSafeInteger( itemIndex ) ) this._useItem( itemIndex, { autoplay } );
		else this._useItem( this.itemIndex, { autoplay } );
		this._mini = false;
		this.el.classList.remove( 'is-mini' );
		this.host.classList.remove( 'has-bilibili-mini' );
		this.el.hidden = false;
		this.host.classList.add( 'has-bilibili-window' );
		this.el.classList.remove( 'is-loaded' );
		this._navigate();
		void this.loadPartMetadata();
		this.announceCurrentVideoTitle();
		this._emitDisplayState();
		return true;

	}

	toggleMini() {

		return this._mini ? this.resumeFromMini() : this.enterMini();

	}

	enterMini() {

		if ( this.el.hidden || this._mini ) return false;
		this._mini = true;
		this.toggleTvFullscreen( false );
		this._setQualityMenuOpen( false );
		this._clearItemEndTimer();
		this.el.classList.add( 'is-mini' );
		this.host.classList.add( 'has-bilibili-mini' );
		this.iframe.src = 'about:blank';
		this.el.classList.remove( 'is-loaded' );
		this._loaded = false;
		this._emitDisplayState();
		return true;

	}

	resumeFromMini() {

		if ( ! this._mini ) return false;
		this._mini = false;
		this.el.classList.remove( 'is-mini' );
		this.host.classList.remove( 'has-bilibili-mini' );
		this._replaceIframe();
		this._autoplay = true;
		this.src = this._electron
			? bilibiliVideoPageUrl( this.bvid, this.page, { startSeconds: this.items[ this.itemIndex ]?.startSeconds || 0 } )
			: bilibiliPlayerUrl( this.bvid, this.page, { autoplay: true, startSeconds: this.items[ this.itemIndex ]?.startSeconds || 0 } );
		this.iframe.src = this.src;
		void this.loadPartMetadata();
		this.announceCurrentVideoTitle();
		this._emitDisplayState();
		return true;

	}

	currentVideoTitle() {

		const current = this.items[ this.itemIndex ] || { page: this.page, title: '' };
		return normalizeBilibiliVideoTitle( current.title || this.parts.get( current.page )?.title );

	}

	currentVideoContext() {

		const title = this.currentVideoTitle();
		if ( this.el.hidden || ! title ) return null;
		const timeline = this._controlTimeline();
		const progressSeconds = Math.max( 0, Math.floor( Number( timeline.current ) || 0 ) );
		const durationSeconds = Number.isFinite( timeline.duration ) && timeline.duration > 0
			? Math.floor( timeline.duration ) : null;
		return { title, progressSeconds, durationSeconds };

	}

	announceCurrentVideoTitle() {

		const context = this.currentVideoContext();
		if ( ! context || typeof this.onVideoTitleChange !== 'function'
			|| context.title === this._announcedVideoTitle ) return false;
		const title = context.title;
		this._announcedVideoTitle = title;
		this.onVideoTitleChange( title );
		return true;

	}

	setWide( wide ) {

		return this.setWidthTier( wide ? 1 : 0 );

	}

	get widthTier() {

		return this._widthTier;

	}

	get displayState() {

		return Object.freeze( {
			hidden: this.el.hidden,
			mini: this._mini,
			fullscreen: this.el.classList.contains( 'is-tv-fullscreen' ),
			widthTier: this._widthTier,
		} );

	}

	get playbackState() {

		return Object.freeze( { ...this._playback } );

	}

	_emitDisplayState() {

		try {

			this.onDisplayStateChange?.( this.displayState );

		} catch ( error ) {

			console.error( 'Bilibili display-state listener failed', error );

		}

	}

	// Visible television bounds in CSS pixels. Consumers use the document viewport rather than the
	// player box so the result stays comparable with the full-screen game camera projection.
	getViewportBounds() {

		if ( this.el.hidden || this._mini ) return null;
		const rect = this.el.querySelector( '.gm-bili-tv' )?.getBoundingClientRect();
		const view = this.el.ownerDocument?.defaultView;
		const viewportWidth = view?.innerWidth || this.el.ownerDocument?.documentElement?.clientWidth || 0;
		const viewportHeight = view?.innerHeight || this.el.ownerDocument?.documentElement?.clientHeight || 0;
		if ( ! rect || ! ( rect.width > 0 ) || ! ( rect.height > 0 ) || ! viewportWidth || ! viewportHeight ) return null;
		return {
			left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
			width: rect.width, height: rect.height, viewportWidth, viewportHeight,
		};

	}

	stepWidth( direction ) {

		return this.setWidthTier( this._widthTier + Math.sign( Number( direction ) || 0 ) );

	}

	setWidthTier( tier ) {

		tier = Math.max( 0, Math.min( MAX_WIDTH_TIER, Math.trunc( Number( tier ) || 0 ) ) );
		if ( this._mini || this._widthTier === tier ) return false;
		this._setWidthTierState( tier );
		return true;

	}

	_setWidthTierState( tier ) {

		this._widthTier = Math.max( 0, Math.min( MAX_WIDTH_TIER, Math.trunc( Number( tier ) || 0 ) ) );
		this._wide = this._widthTier === 1;
		this.el.classList.toggle( 'is-wide', this._widthTier === 1 );
		this.el.classList.toggle( 'is-extra-wide', this._widthTier === 2 );
		this.el.classList.toggle( 'is-max-wide', this._widthTier === 3 );
		this.el.classList.toggle( 'is-screen-wide', this._widthTier === MAX_WIDTH_TIER );
		this.host.classList.toggle( 'has-bilibili-wide', this._widthTier === 1 );
		this.host.classList.toggle( 'has-bilibili-extra-wide', this._widthTier === 2 );
		this.host.classList.toggle( 'has-bilibili-max-wide', this._widthTier === 3 );
		this.host.classList.toggle( 'has-bilibili-screen-wide', this._widthTier === MAX_WIDTH_TIER );
		this._emitDisplayState();

	}

	_useItem( index, { autoplay = false } = {} ) {

		this._clearItemEndTimer();
		this._advancing = false;
		this._qualityRequestId ++;
		this._qualityPending = null;
		this._setQualityBusy( false );
		this._setQualityStatus( '' );
		this.itemIndex = Math.min( this.items.length - 1, Math.max( 0, Number( index ) || 0 ) );
		this._playbackId ++;
		const item = this.items[ this.itemIndex ];
		this.bvid = item.bvid;
		this.page = item.page;
		this._autoplay = autoplay;
		this.src = this._electron
			? bilibiliVideoPageUrl( this.bvid, this.page, { startSeconds: item.startSeconds || 0 } )
			: bilibiliPlayerUrl( this.bvid, this.page, { autoplay, startSeconds: item.startSeconds || 0 } );
		this.iframe.setAttribute( 'aria-label', `哔哩哔哩视频 ${ this.bvid }` );
		this._playback = { currentTime: 0, duration: null, paused: true, width: 0, height: 0, muted: false, volume: 1 };
		this._qualityRequestKey = null;
		this._qualityPending = null;
		this._selectedQuality = null;
		this._danmakuPlaybackId = null;
		this._scrubbing = false;
		this._scrubValue = null;
		this._seekTarget = null;
		this._seekTargetUntil = 0;
		this._syncPlaybackControls();
		this._syncLabels();
		this.onItemChange?.( this );

	}

	_navigate() {

		if ( ! this.iframe ) return;
		if ( this.iframe.getAttribute( 'src' ) === this.src ) return;
		this._qualityRequestId ++;
		this._qualityPending = null;
		this._setQualityBusy( false );
		this.el.classList.remove( 'is-loaded' );
		this._loaded = false;
		this._frameReady = false;
		this._qualityRequestKey = null;
		this._qualityPending = null;
		this._scrubbing = false;
		this._scrubValue = null;
		this._seekTarget = null;
		this._seekTargetUntil = 0;
		this.iframe.src = this.src;

	}

	_sendCommand( command ) {

		if ( ! this._electron || ! this._frameReady || ! this.iframe?.send || this._mini || this.el.hidden ) return false;
		this.iframe.send( ELECTRON_COMMAND_CHANNEL, command );
		return true;

	}

	async _requestElectronQuality( qn, { automatic = false } = {} ) {

		const bridge = globalThis.tidewaterElectron;
		if ( bridge?.setBilibiliQuality ) {

			const requestId = ++ this._qualityRequestId;
			this._qualityRequestKey = `${ this.bvid }:${ this.page }:${ qn }`;
			this._qualityPending = qn;
			this._setQualityBusy( true, qn, ! automatic );
			try {

				const result = await bridge.setBilibiliQuality( qn );
				if ( requestId !== this._qualityRequestId ) return false;
				const final = result?.final || {};
				const finalHeight = Math.max( 0, Number( final.height ) || 0 );
				const finalQuality = Number.isFinite( Number( result?.quality ) )
					? Number( result.quality ) : finalHeight > 0 ? this._heightToQuality( finalHeight ) : null;
				if ( finalHeight > 0 ) {

					this._playback.height = finalHeight;
					this._playback.width = Math.max( 0, Number( final.width ) || this._playback.width );
					this.el.dataset.videoHeight = String( finalHeight );

				}
				if ( finalQuality !== null ) this.el.dataset.bilibiliQuality = String( finalQuality );
				if ( result?.ok ) {

					this._selectedQuality = Number.isFinite( finalQuality ) ? finalQuality : qn;
					const actualLabel = qualityLabelFromQuality( this._selectedQuality ) !== '--'
						? qualityLabelFromQuality( this._selectedQuality ) : qualityLabelFromHeight( finalHeight );
					this.qualityCurrent.textContent = actualLabel;
					this._setQualityStatus( automatic ? '' : `已切换至 ${ actualLabel }`, 'success', 4000 );
					this._renderQualityMenu();
					this._syncPlaybackControls();
					return true;

				}
				const actualLabel = qualityLabelFromHeight( finalHeight ) !== '--'
					? qualityLabelFromHeight( finalHeight ) : qualityLabelFromQuality( finalQuality );
				const target = qualityLabelFromQuality( qn );
				if ( Number.isFinite( finalQuality ) ) this._selectedQuality = finalQuality;
				const error = String( result?.error || '播放器没有确认清晰度切换' );
				this._setQualityStatus(
					`${ target } 切换失败${ actualLabel !== '--' ? ` · 当前 ${ actualLabel }` : '' } · ${ error }`,
					'error',
					7000,
				);
				if ( result?.requiresLogin ) this._setLoginState( false );
				if ( result?.error ) console.debug( 'Bilibili quality request rejected', result.error );
				this._syncPlaybackControls();
				if ( ! automatic && result?.requiresLogin ) await this._openBilibiliLogin( qn );
				return false;

			} catch ( error ) {

				console.debug( 'Bilibili quality request failed', error );
				if ( requestId === this._qualityRequestId ) {

					this._setQualityStatus( `${ qualityLabelFromQuality( qn ) } 切换失败 · ${ error?.message || String( error ) }`, 'error', 7000 );

				}

			} finally {

				if ( requestId === this._qualityRequestId ) {

					this._qualityPending = null;
					this._setQualityBusy( false );

				}

			}
			return false;

		}
		this._sendCommand( { type: 'quality', qn } );
		return false;

	}

	async _setElectronMuted( muted ) {

		const bridge = globalThis.tidewaterElectron;
		if ( bridge?.setBilibiliMuted ) {

			try {

				const result = await bridge.setBilibiliMuted( muted );
				if ( result?.ok ) {

					this._playback.muted = Boolean( result.muted );
					this._mutedOverride = Boolean( result.muted );
					this._syncPlaybackControls();
					return true;

				}

			} catch {}

		}
		this._sendCommand( { type: 'mute', muted } );
		return false;

	}

	async _setElectronVolume( percent ) {

		const volume = Math.max( 0, Math.min( 1, Number( percent ) / 100 ) );
		const bridge = globalThis.tidewaterElectron;
		if ( bridge?.setBilibiliVolume ) {

			try {

				const result = await bridge.setBilibiliVolume( volume );
				if ( result?.ok ) {

					this._playback.volume = Number( result.volume );
					this._playback.muted = Boolean( result.muted );
					this._mutedOverride = Boolean( result.muted );
					this._volumeOverride = Number( result.volume );
					this._syncPlaybackControls();
					return true;

				}

			} catch {}

		}
		this._sendCommand( { type: 'volume', volume } );
		return false;

	}

	_syncElectronConfig() {

		if ( ! this._electron || ! this._frameReady || ! this.iframe?.send ) return false;
		const item = this.items[ this.itemIndex ];
		return this.iframe.send( ELECTRON_COMMAND_CHANNEL, {
			type: 'configure',
			autoplay: this._autoplay,
			bvid: this.bvid,
			page: this.page,
			startSeconds: Number( item?.startSeconds ) || 0,
			endSeconds: Number.isFinite( Number( item?.endSeconds ) ) ? Number( item.endSeconds ) : null,
			preferredQuality: this._preferredQuality,
			requestQuality: this._loggedIn || this._preferredQuality <= 32,
			playbackId: this._playbackId,
		} );

	}

	_handleElectronMessage( message ) {

		if ( ! message || typeof message !== 'object' ) return;
		if ( message.type === 'context-menu' ) {

			const rect = this.screen.getBoundingClientRect();
			const x = Number( message.x );
			const y = Number( message.y );
			this.onContextMenuRequest?.( {
				x: rect.left + Math.max( 0, Math.min( rect.width, Number.isFinite( x ) ? x : rect.width / 2 ) ),
				y: rect.top + Math.max( 0, Math.min( rect.height, Number.isFinite( y ) ? y : rect.height / 2 ) ),
			} );
			return;

		}
		if ( message.type === 'player-focus' ) {

			this._setKeyboardActive( true );
			this._emitInteract( { source: 'player' } );
			return;

		}
		if ( message.type === 'player-shortcut' ) {

			this._setKeyboardActive( true );
			window.dispatchEvent( new KeyboardEvent( 'keydown', {
				code: String( message.code || '' ),
				key: String( message.key || '' ),
				repeat: Boolean( message.repeat ),
				bubbles: true,
				cancelable: true,
			} ) );
			return;

		}
		if ( message.type === 'ready' || message.type === 'video-ready' ) {

			this._frameReady = true;
			this._syncElectronConfig();
			return;

		}
		if ( message.type === 'state' ) {

			const playbackId = Number( message.playbackId );
			if ( Number.isFinite( playbackId ) && playbackId !== this._playbackId ) return;
			if ( message.attached && Number( message.width ) > 0 && Number( message.height ) > 0 ) this._invalidSkips = 0;
			const duration = Number( message.duration );
			const currentTime = Math.max( 0, Number( message.currentTime ) || 0 );
			const reportedVolume = Math.max( 0, Math.min( 1, Number( message.volume ) || 0 ) );
			const reportedMuted = Boolean( message.muted );
			if ( this._volumeOverride !== null && Math.abs( reportedVolume - this._volumeOverride ) > 0.005 ) {

				this._volumeOverride = null;
				this._mutedOverride = null;

			}
			if ( this._mutedOverride !== null && reportedMuted !== this._mutedOverride ) this._mutedOverride = null;
			if ( this._seekTarget !== null ) {

				const settled = Math.abs( currentTime - this._seekTarget ) <= 1.5;
				if ( settled || performance.now() >= this._seekTargetUntil ) this._seekTarget = null;

			}
			this._playback = {
				currentTime,
				duration: Number.isFinite( duration ) && duration > 0 ? duration : null,
				paused: Boolean( message.paused ),
				width: Math.max( 0, Number( message.width ) || 0 ),
				height: Math.max( 0, Number( message.height ) || 0 ),
				muted: this._mutedOverride ?? reportedMuted,
				volume: this._volumeOverride ?? reportedVolume,
			};
			if ( message.attached ) {

				this._loaded = true;
				this.el.classList.add( 'is-loaded' );
				const requested = this._preferredQuality;
				const key = `${ this.bvid }:${ this.page }:${ requested }`;
				if ( ( this._loggedIn || requested <= 32 ) && this._qualityRequestKey !== key && this._qualityPending === null ) {

					this._qualityRequestKey = key;
					void this._requestElectronQuality( requested, { automatic: true } );

				}

			}
			if ( Number.isFinite( playbackId ) && this._danmakuPlaybackId !== playbackId ) {

				this._danmakuPlaybackId = playbackId;
				void globalThis.tidewaterElectron?.disableBilibiliDanmaku?.();

			}
			const selectedLabel = qualityLabelFromQuality( this._selectedQuality );
			this.qualityCurrent.textContent = selectedLabel !== '--'
				? selectedLabel : qualityLabelFromHeight( this._playback.height );
			this._renderQualityMenu();
			this._syncPlaybackControls();
			return;

		}
		if ( message.type === 'edge' ) {

			const playbackId = Number( message.playbackId );
			if ( Number.isFinite( playbackId ) && playbackId !== this._playbackId ) return;
			this._advanceByConfig();
			return;

		}
		if ( message.type === 'playback-error' ) {

			console.warn( 'Bilibili playback error', message.message );
			return;

		}
		if ( message.type === 'quality-requested' ) {

			this.el.dataset.bilibiliQuality = String( message.qn );

		}

	}

	_controlEnd() {

		const item = this.items[ this.itemIndex ];
		const configured = Number( item?.endSeconds );
		if ( Number.isFinite( configured ) && configured > 0 ) return configured;
		if ( Number.isFinite( this._playback.duration ) ) return this._playback.duration;
		return null;

	}

	_controlTimeline( scrubRelative = this._scrubValue ) {

		const item = this.items[ this.itemIndex ];
		const start = Math.max( 0, Number( item?.startSeconds ) || 0 );
		const end = this._controlEnd();
		const duration = Number.isFinite( end ) && end > start ? end - start : null;
		const relative = Number.isFinite( scrubRelative ) ? scrubRelative : Number( this.progress?.value ) || 0;
		const absolute = this._seekTarget ?? ( this._scrubbing ? start + relative : null ) ?? this._playback.currentTime;
		const current = Math.max( 0, Math.min( duration ?? Number.POSITIVE_INFINITY, absolute - start ) );
		return { start, end, duration, current };

	}

	_advanceByConfig() {

		if ( this._advancing || this._mini || this.el.hidden ) return false;
		this._advancing = true;
		this._scrubbing = false;
		this._scrubValue = null;
		this._seekTarget = null;
		if ( this.nextPage() ) return true;
		this._sendCommand( { type: 'pause' } );
		this._advancing = false;
		return false;

	}

	_syncPlaybackControls() {

		if ( ! this._electron || ! this.controls ) return;
		const timeline = this._controlTimeline();
		const current = this._seekTarget !== null ? Math.max( 0, timeline.current ) : timeline.current;
		this.playButton.classList.toggle( 'is-paused', this._playback.paused );
		this.playButton.setAttribute( 'aria-label', this._playback.paused ? '播放' : '暂停' );
		const muted = this._playback.muted || this._playback.volume === 0;
		this.volumeButton.classList.toggle( 'is-muted', muted );
		this.volumeButton.setAttribute( 'aria-label', muted ? '取消静音' : '静音' );
		const volumePercent = Math.round( this._playback.volume * 100 );
		this.volumeSlider.value = String( volumePercent );
		this.volumeSlider.style.setProperty( '--gm-bili-volume', `${ volumePercent }%` );
		this.volumeValue.textContent = String( volumePercent );
		for ( const progress of [ this.progress, this.edgeProgress ] ) {

			progress.disabled = timeline.duration === null;
			progress.min = '0';
			progress.max = String( timeline.duration ?? 1 );
			progress.value = String( current );

		}
		const progressPercent = timeline.duration ? Math.min( 100, current / timeline.duration * 100 ) : 0;
		this.progress.style.setProperty( '--gm-bili-progress', `${ progressPercent }%` );
		this.progressEdge.style.setProperty( '--gm-bili-progress', `${ progressPercent }%` );
		if ( this._progressHoverRatio !== null ) {

			this._renderProgressTooltip( this._progressHoverRatio );

		}
		const showHours = timeline.duration >= 3600;
		this.timeLabel.textContent = `${ formatPlaybackTime( current, showHours ) } / ${ formatPlaybackTime( timeline.duration, showHours ) }`;
		if ( this._playback.height > 0 ) this.el.dataset.videoHeight = String( this._playback.height );

	}

	_clearItemEndTimer() {

		if ( this._endTimer !== null ) clearTimeout( this._endTimer );
		this._endTimer = null;

	}

	_scheduleItemEnd() {

		this._clearItemEndTimer();
		const item = this.items[ this.itemIndex ];
		const start = Number( item?.startSeconds ) || 0;
		const end = Number( item?.endSeconds );
		if ( this._electron ) return;
		if ( this._mini || this.el.hidden || ! Number.isFinite( end ) || end <= start ) return;
		this._endTimer = setTimeout( () => {

			this._endTimer = null;
			if ( this._mini || this.el.hidden ) return;
			this.nextPage();

		}, ( end - start ) * 1000 );

	}

	async loadPartMetadata() {

		const bvid = this.bvid;
		const cached = metadataCache.get( bvid );
		if ( cached ) {

			this._mergeParts( cached );
			return cached;

		}
		this._metadataController?.abort();
		const controller = this._metadataController = new AbortController();
		try {

			const response = await fetch( `/api/bilibili/parts?bvid=${ encodeURIComponent( bvid ) }`, {
				headers: { Accept: 'application/json' },
				signal: controller.signal,
			} );
			if ( ! response.ok ) return null;
			const body = await response.json();
			if ( this.bvid !== bvid || ! Array.isArray( body?.pages ) ) return null;
			const pages = body.pages
				.map( ( part ) => ( { page: Number( part.page ), title: String( part.title || part.part || '' ).trim(), durationSeconds: Number( part.durationSeconds ) || 0 } ) )
				.filter( ( part ) => Number.isSafeInteger( part.page ) && part.page > 0 );
			if ( ! pages.length ) return null;
			metadataCache.set( bvid, pages );
			this._mergeParts( pages );
			return pages;

		} catch ( error ) {

			if ( error.name !== 'AbortError' ) console.debug( 'Bilibili part metadata unavailable', error );
			return null;

		} finally {

			if ( this._metadataController === controller ) this._metadataController = null;

		}

	}

	unload() {

		this._metadataController?.abort();
		this.toggleTvFullscreen( false );
		this._setQualityMenuOpen( false );
		this._metadataController = null;
		this._clearItemEndTimer();
		this.iframe.src = 'about:blank';
		this._mini = false;
		this._wide = false;
		this._widthTier = 2;
		this.el.hidden = true;
		this.el.classList.remove( 'is-loaded', 'is-mini', 'is-wide', 'is-extra-wide', 'is-max-wide', 'is-screen-wide' );
		this.host.classList.remove( 'has-bilibili-window' );
		this.host.classList.remove(
			'has-bilibili-mini',
			'has-bilibili-wide',
			'has-bilibili-extra-wide',
			'has-bilibili-max-wide',
			'has-bilibili-screen-wide',
		);
		this._loaded = false;
		this._setKeyboardActive( false );
		this._emitDisplayState();

	}

	setPaused( paused ) {

		this.el.classList.toggle( 'is-pause-foreground', !! paused );

	}

	_mergeParts( pages ) {

		for ( const part of pages ) {

			const title = part.title || `第 ${ part.page } P`;
			this.parts.set( part.page, { title, durationSeconds: part.durationSeconds || 0 } );

		}
		if ( this._autoItems ) {

			const page = this.page;
			const previous = this.items[ this.itemIndex ];
			const configuredTitle = this.source?.title || previous?.title || '';
			this.items = [ ...pages ].sort( ( a, b ) => a.page - b.page ).map( ( part ) => ( {
				bvid: this.bvid,
				page: part.page,
				title: configuredTitle || part.title || `第 ${ part.page } P`,
				durationSeconds: part.durationSeconds || 0,
				startSeconds: previous?.startSeconds || 0,
				endSeconds: previous?.endSeconds,
				sort: previous?.sort ?? Number.POSITIVE_INFINITY,
			} ) );
			this.totalPages = this.items.length;
			this.itemIndex = Math.max( 0, this.items.findIndex( ( item ) => item.page === page ) );

		} else {

			for ( const item of this.items ) {

				if ( item.bvid === this.bvid && ! item.title ) item.title = this.parts.get( item.page )?.title || '';

			}

		}
		this._syncLabels();
		this.announceCurrentVideoTitle();

	}

	_syncLabels() {

		const current = this.items[ this.itemIndex ] || { bvid: this.bvid, page: this.page, title: '' };
		const currentTitle = current.title || this.parts.get( current.page )?.title || `第 ${ current.page } P`;
		const position = this.itemIndex + 1;
		this.titleLabel.textContent = currentTitle;
		const playlistIndex = this._playlistIndex();
		const length = this.playlist.length;
		const cyclic = playlistIndex >= 0 && length > 1;
		const nextIndex = cyclic ? ( playlistIndex + 1 ) % length : -1;
		const previousIndex = cyclic ? ( playlistIndex - 1 + length ) % length : -1;
		const next = cyclic ? this.playlist[ nextIndex ] : null;
		const previous = cyclic ? this.playlist[ previousIndex ] : null;
		this.nextButton.disabled = ! next;
		this.nextButton.setAttribute( 'aria-label', next ? `下一集：${ next.title }（${ nextIndex + 1 }/${ length }） · 快捷键 ]` : '没有其他视频' );
		this.previousButton.disabled = ! previous;
		this.previousButton.setAttribute( 'aria-label', previous ? `上一集：${ previous.title }（${ previousIndex + 1 }/${ length }）` : '没有其他视频' );

	}

	dispose() {

		this._unsubscribeInvalidVideo?.();
		window.removeEventListener( 'keydown', this._onShortcut, true );
		window.removeEventListener( 'blur', this._onWindowBlur );
		if ( this._onQualityOutside ) document.removeEventListener( 'pointerdown', this._onQualityOutside, true );
		if ( this._onDocumentPointerDown ) document.removeEventListener( 'pointerdown', this._onDocumentPointerDown, true );
		this.unload();
		this.el.remove();

	}

}
