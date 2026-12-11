import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen, session, shell, Tray } from 'electron';
import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer, preview } from 'vite';
import { AnchorTvAdapterHost } from './anchor-tv-adapter-host.mjs';
import { AnchorTvSnapshotServer } from './anchor-tv-snapshot-server.mjs';
import { AnchorTvWindowStateStore } from './anchor-tv-window-state.mjs';

const electronRoot = dirname( fileURLToPath( import.meta.url ) );
const projectRoot = resolve( electronRoot, '..' );
const tvPreload = join( electronRoot, 'anchor-tv-preload.cjs' );
const bilibiliPreload = join( electronRoot, 'bilibili-preload.cjs' );
const localPreload = join( electronRoot, 'local-preload.cjs' );
const adapterRoot = join( electronRoot, 'anchor-tv-adapters' );
const trayIconPath = join( electronRoot, 'assets', 'anchor-tv-tray.png' );
const appIconPath = join( electronRoot, 'assets', 'anchor-tv.ico' );
const BILIBILI_PARTITION = 'persist:tidewater-bilibili';
const LOCAL_PARTITION = 'persist:anchor-tv-local';
const TV_UI_PORT = Number( process.env.ANCHOR_TV_RENDERER_PORT ) || 5192;
const TV_API_PORT = Number( process.env.ANCHOR_TV_API_PORT ) || 5193;
const controlDiscoveryFile = process.env.ANCHOR_TV_CONTROL_DISCOVERY_FILE?.trim()
	|| join( app.getPath( 'temp' ), 'anchor-tv', 'control.json' );
const mediaControlToken = randomUUID();
const MINI_SIZE = 55;
const WIDTH_RATIOS = [ 0.34, 0.44, 0.56, 0.72, 0.9 ];
const production = app.isPackaged || process.argv.includes( '--production' );
const smokeTest = process.argv.includes( '--smoke-test' );
const localSmokeTest = smokeTest && process.argv.includes( '--smoke-local' );
const smokeScreenshot = smokeTest && process.argv.includes( '--smoke-screenshot' );
const createShortcutRequested = process.argv.includes( '--create-desktop-shortcut' );
const INPUT_LOCK_ACCELERATOR = 'Control+Alt+T';
app.setName( 'Anchor TV' );
app.setPath( 'userData', process.env.ANCHOR_TV_USER_DATA?.trim()
	|| join( app.getPath( 'appData' ), 'AnchorTV' ) );
const windowState = new AnchorTvWindowStateStore(
	join( app.getPath( 'userData' ), 'anchor-tv-window-state.json' ),
);
const hasSingleInstanceLock = app.requestSingleInstanceLock();

let mainWindow = null;
let loginWindow = null;
let rendererServer = null;
let snapshotServer = null;
let snapshotSessionId = '';
let adapterHost = null;
let tray = null;
let trayMenu = null;
let shutdownPromise = null;
let videoGuest = null;
let activeGuestPlatform = null;
let rendererOrigin = '';
let isQuitting = false;
let bilibiliTvFullscreen = false;
let qualityGeneration = 0;
let qualityQueue = Promise.resolve();
let displayState = Object.freeze( { hidden: false, mini: true, fullscreen: false, widthTier: 2 } );
let preFullscreenBounds = null;
let customWidth = null;
let resizeState = null;
let windowMoveState = null;
let anchorX = null;
let anchorY = null;
let inputLocked = false;
let inputLockShortcutRegistered = false;

app.commandLine.appendSwitch( 'autoplay-policy', 'no-user-gesture-required' );
app.commandLine.appendSwitch( 'lang', 'zh-CN' );
app.commandLine.appendSwitch( 'force-webrtc-ip-handling-policy', 'disable_non_proxied_udp' );
app.commandLine.appendSwitch(
	'host-resolver-rules',
	'MAP hw-v2-web-player-tracker.biliapi.net 0.0.0.0, MAP hw-v2-web-player-tracker.biliapi.net. 0.0.0.0',
);

function bilibiliUserAgent() {

	const chromeVersion = process.versions.chrome || '143.0.0.0';
	return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ chromeVersion } Safari/537.36`;

}

function isBilibiliHost( rawUrl ) {

	try {

		const url = new URL( rawUrl );
		return url.protocol === 'https:' && ( url.hostname === 'bilibili.com' || url.hostname.endsWith( '.bilibili.com' ) );

	} catch {

		return false;

	}

}

function isAllowedBilibiliVideo( rawUrl ) {

	if ( rawUrl === '' || rawUrl === 'about:blank' ) return true;
	try {

		const url = new URL( rawUrl );
		return url.protocol === 'https:'
			&& ( url.hostname === 'www.bilibili.com' || url.hostname === 'bilibili.com' )
			&& ( url.pathname.startsWith( '/video/' ) || url.pathname === '/blackboard/help.html' );

	} catch {

		return false;

	}

}

function isAllowedLocalVideoSurface( rawUrl ) {

	if ( rawUrl === '' || rawUrl === 'about:blank' ) return true;
	if ( ! rendererOrigin ) return false;
	try {

		const url = new URL( rawUrl );
		return url.protocol === 'http:'
			&& url.origin === rendererOrigin
			&& url.pathname === '/anchor-tv/local-player.html';

	} catch {

		return false;

	}

}

function videoPlatformForUrl( rawUrl ) {

	if ( isAllowedBilibiliVideo( rawUrl ) && rawUrl !== '' && rawUrl !== 'about:blank' ) return 'bilibili';
	if ( isAllowedLocalVideoSurface( rawUrl ) && rawUrl !== '' && rawUrl !== 'about:blank' ) return 'local';
	return null;

}

function videoPlatformForPartition( partition ) {

	if ( partition === BILIBILI_PARTITION ) return 'bilibili';
	if ( partition === LOCAL_PARTITION ) return 'local';
	return null;

}

function configureBilibiliSession() {

	const biliSession = session.fromPartition( BILIBILI_PARTITION );
	biliSession.setUserAgent( bilibiliUserAgent(), 'zh-CN,zh;q=0.9,en;q=0.7' );
	biliSession.setWebRTCIPHandlingPolicy?.( 'disable_non_proxied_udp' );
	biliSession.webRequest.onBeforeRequest( { urls: [ '<all_urls>' ] }, ( details, callback ) => {

		let host = '';
		try {

			host = new URL( details.url ).hostname.replace( /\.$/, '' );

		} catch {}
		callback( { cancel: /(?:^|\.)biliapi\.net$/i.test( host ) && /web-player-tracker/i.test( host ) } );

	} );
	biliSession.setPermissionCheckHandler( () => false );
	biliSession.setPermissionRequestHandler( ( _webContents, _permission, callback ) => callback( false ) );
	biliSession.on( 'will-download', event => event.preventDefault() );
	return biliSession;

}

function configureLocalSession() {

	const localSession = session.fromPartition( LOCAL_PARTITION );
	localSession.setPermissionCheckHandler( () => false );
	localSession.setPermissionRequestHandler( ( _webContents, _permission, callback ) => callback( false ) );
	localSession.on( 'will-download', event => event.preventDefault() );
	return localSession;

}

async function hasBilibiliLogin() {

	const cookies = await configureBilibiliSession().cookies.get( {
		url: 'https://www.bilibili.com/',
		name: 'SESSDATA',
	} );
	return cookies.some( cookie => Boolean( cookie.value ) );

}

async function openBilibiliLogin() {

	if ( loginWindow && ! loginWindow.isDestroyed() ) {

		loginWindow.show();
		loginWindow.focus();
		return hasBilibiliLogin();

	}
	const window = new BrowserWindow( {
		width: 1180,
		height: 780,
		minWidth: 860,
		minHeight: 620,
		parent: mainWindow || undefined,
		show: ! smokeTest,
		backgroundColor: '#ffffff',
		title: '登录哔哩哔哩',
		webPreferences: {
			partition: BILIBILI_PARTITION,
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			spellcheck: false,
		},
	} );
	loginWindow = window;
	window.webContents.setUserAgent( bilibiliUserAgent() );
	window.webContents.setWindowOpenHandler( ( { url } ) => {

		if ( ! isBilibiliHost( url ) ) return { action: 'deny' };
		return {
			action: 'allow',
			overrideBrowserWindowOptions: {
				width: 900,
				height: 700,
				parent: window,
				backgroundColor: '#ffffff',
				webPreferences: {
					partition: BILIBILI_PARTITION,
					contextIsolation: true,
					sandbox: true,
					nodeIntegration: false,
				},
			},
		};

	} );
	const closed = new Promise( resolveClosed => window.once( 'closed', resolveClosed ) );
	await window.loadURL( 'https://passport.bilibili.com/login' );
	await closed;
	if ( loginWindow === window ) loginWindow = null;
	return hasBilibiliLogin();

}

function installWebviewPolicy( window ) {

	window.webContents.on( 'will-attach-webview', ( event, webPreferences, params ) => {

		const platform = videoPlatformForUrl( params.src ) || videoPlatformForPartition( params.partition );
		const allowed = platform === 'local'
			? isAllowedLocalVideoSurface( params.src )
			: platform === 'bilibili'
				? isAllowedBilibiliVideo( params.src )
				: false;
		const partitionedPlatform = videoPlatformForPartition( params.partition );
		if ( ! allowed || partitionedPlatform && partitionedPlatform !== platform ) {

			event.preventDefault();
			return;

		}
		delete webPreferences.preloadURL;
		webPreferences.preload = platform === 'local' ? localPreload : bilibiliPreload;
		webPreferences.partition = platform === 'local' ? LOCAL_PARTITION : BILIBILI_PARTITION;
		webPreferences.nodeIntegration = false;
		webPreferences.nodeIntegrationInSubFrames = false;
		webPreferences.contextIsolation = true;
		webPreferences.sandbox = true;
		webPreferences.webSecurity = true;
		webPreferences.allowRunningInsecureContent = false;

	} );
	window.webContents.on( 'did-attach-webview', ( _event, guest ) => {

		videoGuest = guest;
		activeGuestPlatform = guest.session === session.fromPartition( LOCAL_PARTITION )
			? 'local'
			: guest.session === session.fromPartition( BILIBILI_PARTITION )
				? 'bilibili'
				: videoPlatformForUrl( guest.getURL() );
		guest.setUserAgent( bilibiliUserAgent() );
		guest.setWindowOpenHandler( () => ( { action: 'deny' } ) );
		guest.on( 'before-input-event', ( event, input ) => {

			if ( input.type === 'keyDown' && input.key === 'Escape' && bilibiliTvFullscreen ) {

				event.preventDefault();
				void window.webContents.executeJavaScript( 'window.__anchorTv?.exitTvFullscreen?.()' ).catch( () => {} );
				return;

			}
			if ( input.type === 'keyDown' && input.control && ! input.alt && ! input.meta
				&& String( input.key || '' ).toLowerCase() === 'h' ) {

				event.preventDefault();
				void window.webContents.executeJavaScript( 'window.__anchorTv?.toggleTvFullscreen?.()' ).catch( () => {} );
				return;

			}
			if ( input.type === 'keyDown' && input.control && ! input.alt && ! input.meta
				&& String( input.key || '' ).toLowerCase() === 'y' ) {

				event.preventDefault();
				if ( ! input.isAutoRepeat ) {

					void window.webContents.executeJavaScript( 'window.__anchorTv?.toggleCurtain?.()' ).catch( () => {} );

				}
				return;

			}
			if ( input.type === 'keyDown' && ! input.control && ! input.alt && ! input.meta ) {

				const code = String( input.code || '' );
				const key = String( input.key || '' );
				let command = '';
				if ( code === 'ArrowLeft' || key === 'ArrowLeft' ) command = 'seekRelative(-5)';
				else if ( code === 'ArrowRight' || key === 'ArrowRight' ) command = 'seekRelative(5)';
				else if ( code === 'ArrowUp' || key === 'ArrowUp' ) command = 'adjustVolumeBy(10)';
				else if ( code === 'ArrowDown' || key === 'ArrowDown' ) command = 'adjustVolumeBy(-10)';
				else if ( code === 'Space' || key === ' ' ) command = 'togglePlayback()';
				else if ( code === 'BracketRight' || key === ']' ) command = 'nextPage()';
				if ( command ) {

					event.preventDefault();
					if ( ! input.isAutoRepeat || ! command.startsWith( 'togglePlayback' ) ) {

						void window.webContents.executeJavaScript( `window.__anchorTv?.${ command }` ).catch( () => {} );

					}

				}

			}

		} );
		const reportInvalidVideo = url => {

			if ( ! window.isDestroyed() ) {
				window.webContents.send( 'tidewater-bilibili:invalid-video', { url: String( url || '' ).slice( 0, 2048 ) } );
			}

		};
		const guardNavigation = ( event, url ) => {

			const allowed = activeGuestPlatform === 'local'
				? isAllowedLocalVideoSurface( url )
				: activeGuestPlatform === 'bilibili' && isAllowedBilibiliVideo( url );
			if ( allowed ) return;
			event.preventDefault();
			if ( activeGuestPlatform === 'bilibili' && isBilibiliHost( url ) ) reportInvalidVideo( url );

		};
		guest.on( 'will-navigate', guardNavigation );
		guest.on( 'will-redirect', guardNavigation );

	} );

}

async function disableBilibiliDanmaku() {

	if ( activeGuestPlatform !== 'bilibili' || ! videoGuest || videoGuest.isDestroyed() ) return { ok: false };
	return videoGuest.executeJavaScript( `(() => {
		const player = window.player;
		let apiClosed = false;
		try {
			player?.danmaku?.close?.();
			apiClosed = player?.danmaku?.isOpen?.() === false;
		} catch {}
		const input = document.querySelector( '.bpx-player-dm-switch input' );
		if ( input?.checked ) input.click();
		return { ok: apiClosed || ! input || input.checked === false };
	})()` );

}

async function setBilibiliMuted( muted ) {

	if ( activeGuestPlatform !== 'bilibili' || ! videoGuest || videoGuest.isDestroyed() ) return { ok: false, error: 'B站播放器尚未加载' };
	return videoGuest.executeJavaScript( `(() => {
		const player = window.player;
		if ( ! player || typeof player.setMuted !== 'function' ) return { ok: false, error: 'B站播放器没有可用静音接口' };
		player.setMuted(${ Boolean( muted ) });
		return { ok: true, muted: typeof player.getMuted === 'function' ? Boolean( player.getMuted() ) : ${ Boolean( muted ) } };
	})()` );

}

async function setBilibiliVolume( volume ) {

	const normalized = Math.max( 0, Math.min( 1, Number( volume ) || 0 ) );
	if ( activeGuestPlatform !== 'bilibili' || ! videoGuest || videoGuest.isDestroyed() ) return { ok: false, error: 'B站播放器尚未加载' };
	return videoGuest.executeJavaScript( `(() => {
		const player = window.player;
		if ( ! player || typeof player.setVolume !== 'function' ) return { ok: false, error: 'B站播放器没有可用音量接口' };
		player.setVolume(${ normalized });
		if ( ${ normalized } > 0 && typeof player.setMuted === 'function' ) player.setMuted(false);
		return {
			ok: true,
			volume: typeof player.getVolume === 'function' ? Number( player.getVolume() ) : ${ normalized },
			muted: typeof player.getMuted === 'function' ? Boolean( player.getMuted() ) : false
		};
	})()` );

}

async function executeAnchorTvMediaCommand( input ) {

	if ( ! mainWindow || mainWindow.isDestroyed() ) {

		return {
			ok: false,
			status: 'UNAVAILABLE',
			error: 'Anchor TV window is unavailable',
		};

	}
	const action = String( input?.action || '' ).trim().toUpperCase();
	const supported = new Set( [
		'PAUSE',
		'RESUME',
		'NEXT',
		'PREVIOUS',
		'SET_VOLUME',
		'ADJUST_VOLUME',
		'PLAY_TITLE',
	] );
	if ( ! supported.has( action ) ) {

		return {
			ok: false,
			status: 'REJECTED',
			error: 'Unsupported media action',
		};

	}
	const options = {
		volumePercent: Number( input?.volumePercent ),
		deltaPercent: Number( input?.deltaPercent ),
		query: String( input?.query || '' ).trim().slice( 0, 200 ),
	};
	const script = `(async () => {
		const wait = (milliseconds) => new Promise((resolveWait) => setTimeout(resolveWait, milliseconds));
		const tv = window.__anchorTv;
		if (!tv || typeof tv.mediaControl !== 'function') {
			return { status: 'UNAVAILABLE', message: '播放器尚未就绪' };
		}
		const result = tv.mediaControl(${ JSON.stringify( action ) }, ${ JSON.stringify( options ) });
		if (['PAUSE', 'RESUME'].includes(${ JSON.stringify( action ) })) {
			const expectedPaused = ${ JSON.stringify( action === 'PAUSE' ) };
			for (let attempt = 0; attempt < 20; attempt++) {
				const current = tv.controlSnapshot?.() || {};
				if (current.attached === true && Boolean(current.paused) === expectedPaused) break;
				await wait(125);
			}
		}
		const playback = tv.controlSnapshot?.() || null;
		const confirmed = ${ JSON.stringify( action === 'PAUSE' ) }
			? playback?.attached === true && playback?.paused === true
			: ${ JSON.stringify( action === 'RESUME' ) }
				? playback?.attached === true && playback?.paused === false
				: result.status === 'APPLIED';
		return {
			...result,
			status: result.status === 'APPLIED' && !confirmed ? 'ACCEPTED' : result.status,
			confirmed,
			playback,
		};
	})()`;
	try {

		const result = await mainWindow.webContents.executeJavaScript( script );
		return {
			ok: result?.status === 'APPLIED',
			status: String( result?.status || 'FAILED' ).slice( 0, 40 ),
			action,
			message: String( result?.message || '' ).slice( 0, 300 ),
			confirmed: result?.confirmed === true,
			playback: result?.playback || null,
			candidates: Array.isArray( result?.candidates )
				? result.candidates.slice( 0, 5 ) : [],
			requestId: String( input?.requestId || '' ).trim().slice( 0, 160 ),
		};

	} catch ( error ) {

		return {
			ok: false,
			status: 'FAILED',
			action,
			error: String( error?.message || error ).slice( 0, 300 ),
			requestId: String( input?.requestId || '' ).trim().slice( 0, 160 ),
		};

	}

}

async function publishControlDiscovery() {

	const controlUrl = `${ snapshotServer.url }/api/tv/control`;
	await mkdir( dirname( controlDiscoveryFile ), { recursive: true } );
	await writeFile( controlDiscoveryFile, `${ JSON.stringify( {
		schemaVersion: 1,
		sourceId: 'anchor-tv',
		sessionId: snapshotSessionId,
		pid: process.pid,
		controlUrl,
		controlToken: mediaControlToken,
		createdAtMs: Date.now(),
	}, null, 2 ) }\n` );

}

async function removeControlDiscovery() {

	try {

		const current = JSON.parse( await readFile( controlDiscoveryFile, 'utf8' ) );
		if ( current?.sourceId !== 'anchor-tv' || current?.sessionId !== snapshotSessionId ) return;
		await unlink( controlDiscoveryFile );

	} catch {}

}

async function applyBilibiliQuality( qn ) {

	if ( ! Number.isInteger( qn ) || ! [ 0, 16, 32, 64, 80 ].includes( qn ) ) {
		throw new Error( '不支持的 B站清晰度' );
	}
	if ( activeGuestPlatform !== 'bilibili' || ! videoGuest || videoGuest.isDestroyed() ) return { ok: false, error: 'B站播放器尚未加载' };
	return videoGuest.executeJavaScript( `(async () => {
		const requested = ${ qn };
		const wait = milliseconds => new Promise( resolveWait => setTimeout( resolveWait, milliseconds ) );
		const player = window.player;
		const snapshot = () => {
			let quality = null;
			try { quality = typeof player?.getQuality === 'function' ? Number( player.getQuality() ) : null; } catch {}
			const active = document.querySelector( '.bpx-player-ctrl-quality-menu-item.bpx-state-active, .bpx-player-ctrl-quality-menu-item[aria-checked="true"]' );
			const activeQn = Number.isFinite( Number( active?.dataset.value ) ) ? Number( active.dataset.value ) : null;
			const media = player?.mediaElement
				|| [ ...document.querySelectorAll( 'video' ) ].sort( ( a, b ) => b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight )[ 0 ]
				|| null;
			return {
				quality: Number.isFinite( quality ) ? quality : activeQn,
				activeQn,
				width: Number( media?.videoWidth ) || 0,
				height: Number( media?.videoHeight ) || 0,
			};
		};
		const selected = state => state.quality === requested || state.activeQn === requested;
		const initial = snapshot();
		if ( selected( initial ) ) return { ok: true, requested, quality: initial.quality, initial, final: initial };
		let apiRequested = false;
		if ( typeof player.requestQuality === 'function' ) {
			apiRequested = true;
			try { await player.requestQuality( requested ); } catch {}
			for ( let attempt = 0; attempt < 12; attempt ++ ) {
				await wait( 250 );
				const current = snapshot();
				if ( selected( current ) ) return { ok: true, requested, quality: current.quality, initial, final: current, apiRequested };
			}
		}
		const root = document.querySelector( '.bpx-player-ctrl-quality' );
		const trigger = root?.querySelector( '.bpx-player-ctrl-quality-result' ) || root;
		try {
			trigger?.click();
			await wait( 120 );
			const item = root?.querySelector( '.bpx-player-ctrl-quality-menu-item[data-value="' + requested + '"]' );
			if ( item && item.getAttribute( 'aria-disabled' ) !== 'true'
				&& ! item.classList.contains( 'bpx-state-disabled' ) && ! item.disabled ) item.click();
		} catch {}
		for ( let attempt = 0; attempt < 20; attempt ++ ) {
			await wait( 200 );
			const current = snapshot();
			if ( selected( current ) ) return { ok: true, requested, quality: current.quality, initial, final: current, apiRequested };
		}
		const final = snapshot();
		return { ok: false, requested, quality: final.quality, initial, final, apiRequested, error: '播放器没有确认清晰度切换' };
	})()` );

}

function setBilibiliQuality( qn ) {

	const generation = ++ qualityGeneration;
	const request = qualityQueue.then( () => generation === qualityGeneration
		? applyBilibiliQuality( qn )
		: { ok: false, superseded: true, error: '清晰度请求已被更新' } );
	qualityQueue = request.catch( () => {} );
	return request;

}

async function waitForRenderer( port ) {

	const url = `http://127.0.0.1:${ port }/anchor-tv/index.html`;
	for ( let attempt = 0; attempt < 100; attempt ++ ) {

		try {

			const response = await fetch( url, { signal: AbortSignal.timeout( 300 ) } );
			if ( response.ok ) return url;

		} catch {}
		await new Promise( resolveWait => setTimeout( resolveWait, 100 ) );

	}
	return null;

}

async function ensureRenderer() {

	const configured = process.env.ANCHOR_TV_RENDERER_URL?.trim();
	if ( configured ) return configured;
	const common = {
		root: projectRoot,
		configFile: join( projectRoot, 'vite.config.js' ),
		logLevel: 'error',
	};
	if ( production ) {

		if ( ! existsSync( join( projectRoot, 'dist', 'anchor-tv', 'index.html' ) ) ) {
			throw new Error( 'dist/anchor-tv/index.html 不存在，请先运行 npm run build' );
		}
		rendererServer = await preview( {
			...common,
			preview: { host: '127.0.0.1', port: TV_UI_PORT, strictPort: true },
		} );

	} else {

		rendererServer = await createViteServer( {
			...common,
			server: { host: '127.0.0.1', port: TV_UI_PORT, strictPort: true },
		} );
		await rendererServer.listen();

	}
	const url = await waitForRenderer( TV_UI_PORT );
	if ( ! url ) throw new Error( `无法连接 Anchor TV renderer: http://127.0.0.1:${ TV_UI_PORT }` );
	return url;

}

async function runLocalVideoSmokeTest( window ) {

	const wait = milliseconds => new Promise( resolveWait => setTimeout( resolveWait, milliseconds ) );
	let tvState = null;
	for ( let attempt = 0; attempt < 80; attempt ++ ) {

		tvState = await window.webContents.executeJavaScript( `(() => {
			const tv = window.__anchorTv;
			if (!tv) return null;
			const entryIndex = tv.playlist.findIndex(entry => entry.platform === 'local');
			if (entryIndex < 0) return { ready: false, reason: 'local-entry-missing' };
			const entry = tv.playlist[entryIndex];
			tv.selectSource(entry.source, { autoplay: true, itemIndex: entry.itemIndex });
			return {
				ready: true,
				entryIndex,
				title: entry.title,
				startSeconds: entry.startSeconds,
			};
		})()` );
		if ( tvState?.ready ) break;
		await wait( 100 );

	}
	if ( ! tvState?.ready ) throw new Error( `Local video entry unavailable: ${ JSON.stringify( tvState ) }` );
	const selectedStartSeconds = Number( tvState.startSeconds ) || 0;
	for ( let attempt = 0; attempt < 160; attempt ++ ) {

		tvState = await window.webContents.executeJavaScript( `(() => {
			const tv = window.__anchorTv;
			const video = tv?._playback;
			const frame = tv?.iframe;
			const quality = document.querySelector('.gm-bili-quality');
			return {
				platform: tv?._platform || '',
				localPath: tv?.localPath || '',
				loaded: Boolean(tv?._loaded),
				width: Number(video?.width) || 0,
				height: Number(video?.height) || 0,
				currentTime: Number(video?.currentTime) || 0,
				paused: Boolean(video?.paused),
				muted: Boolean(video?.muted),
				volume: Number(video?.volume) || 0,
				mutedPreference: Boolean(tv?._mutedPreference),
				volumePreference: Number(tv?._volumePreference),
				frameSrc: frame?.getAttribute('src') || '',
				qualityHidden: quality ? getComputedStyle(quality).display === 'none' : false,
				qualityLabel: document.querySelector('.gm-bili-quality-current')?.textContent || '',
				title: tv?.currentVideoTitle?.() || '',
			};
		})()` );
		if ( tvState.platform === 'local'
			&& tvState.localPath
			&& tvState.loaded
			&& tvState.width > 0
			&& tvState.height > 0
			&& ! tvState.paused
			&& ! tvState.muted
			&& tvState.volume > 0
			&& tvState.currentTime >= selectedStartSeconds ) break;
		await wait( 150 );

	}
	const selectedPath = tvState?.localPath || '';
	if ( ! selectedPath
		|| ! tvState.loaded
		|| tvState.width <= 0
		|| tvState.height <= 0
		|| tvState.paused
		|| tvState.muted
		|| tvState.volume <= 0
		|| ! tvState.frameSrc.includes( '/anchor-tv/local-player.html' )
		|| ! tvState.qualityHidden ) {
		throw new Error( `Local video did not become playable: ${ JSON.stringify( tvState ) }` );
	}
	const originalVolumePreference = await window.webContents.executeJavaScript(
		'Number(window.__anchorTv?._volumePreference) || 1',
	);
	const builtInVolumeSetup = await window.webContents.executeJavaScript( `(async () => {
		const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms));
		const tv = window.__anchorTv;
		const item = tv.items[tv.itemIndex];
		const originalItemVolumePercent = Number(item?.volumePercent) || 100;
		if (item) item.volumePercent = 50;
		tv.setVolumePercent(80);
		tv._syncElectronConfig();
		await wait(500);
		return {
			originalItemVolumePercent,
			uiVolume: Number(tv._playback.volume),
			effectiveVolume: Number(tv._playback.effectiveVolume),
			volumePercent: Number(tv._playback.volumePercent),
		};
	})()` );
	const builtInGuestVolume = Number( await videoGuest.executeJavaScript(
		'document.querySelector("video")?.volume',
	) );
	await window.webContents.executeJavaScript( `(async () => {
		const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms));
		const tv = window.__anchorTv;
		const item = tv.items[tv.itemIndex];
		if (item) item.volumePercent = ${ JSON.stringify( Number( builtInVolumeSetup.originalItemVolumePercent ) || 100 ) };
		tv.setVolumePercent(${ JSON.stringify( Number( originalVolumePreference ) || 1 ) } * 100);
		tv._syncElectronConfig();
		await wait(500);
		return true;
	})()` );
	if ( Math.abs( builtInVolumeSetup.uiVolume - 0.8 ) > 0.02
		|| builtInVolumeSetup.volumePercent !== 50
		|| Math.abs( builtInVolumeSetup.effectiveVolume - 0.4 ) > 0.02
		|| Math.abs( builtInGuestVolume - 0.4 ) > 0.02 ) {
		throw new Error( `Local built-in volume failed: ${ JSON.stringify( {
			builtInVolumeSetup,
			builtInGuestVolume,
		} ) }` );
	}
	const emptyCurtainToggle = await window.webContents.executeJavaScript( `(() => {
		const tv = window.__anchorTv;
		const before = {
			configured: tv.screen.dataset.curtainConfigured,
			state: tv.screen.dataset.curtain,
			clipPath: tv.iframe.style.clipPath,
		};
		tv.toggleCurtain();
		const after = {
			configured: tv.screen.dataset.curtainConfigured,
			state: tv.screen.dataset.curtain,
			clipPath: tv.iframe.style.clipPath,
		};
		return { before, after };
	})()` );
	if ( emptyCurtainToggle.before.configured !== '0'
		|| emptyCurtainToggle.before.state !== '0'
		|| emptyCurtainToggle.before.clipPath !== ''
		|| emptyCurtainToggle.after.configured !== '0'
		|| emptyCurtainToggle.after.state !== '0'
		|| emptyCurtainToggle.after.clipPath !== '' ) {
		throw new Error( `Unconfigured local curtain was not empty: ${ JSON.stringify( emptyCurtainToggle ) }` );
	}
	const timeBeforeShortcut = tvState.currentTime;
	await videoGuest.executeJavaScript(
		"document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))",
	);
	await wait( 80 );
	await videoGuest.executeJavaScript( `document.dispatchEvent(new KeyboardEvent('keydown', {
		code: 'ArrowRight',
		key: 'ArrowRight',
		bubbles: true,
		cancelable: true,
	}))` );
	await wait( 400 );
	const seekShortcutState = await window.webContents.executeJavaScript( `(() => {
		const video = window.__anchorTv?._playback;
		return {
			currentTime: Number(video?.currentTime) || 0,
			duration: Number(video?.duration) || 0,
			paused: Boolean(video?.paused),
			seekTarget: Number(window.__anchorTv?._seekTarget),
			keyboardActive: Boolean(window.__anchorTv?._keyboardActive),
		};
	})()` );
	await videoGuest.executeJavaScript( `document.dispatchEvent(new KeyboardEvent('keydown', {
		code: 'ArrowDown',
		key: 'ArrowDown',
		bubbles: true,
		cancelable: true,
	}))` );
	await wait( 300 );
	const volumeFeedbackDown = await window.webContents.executeJavaScript( `(() => {
		const tv = window.__anchorTv;
		const popover = document.querySelector('.gm-bili-volume-popover');
		const style = popover ? getComputedStyle(popover) : null;
		return {
			volume: Number(tv?._playback?.volume),
			slider: document.querySelector('.gm-bili-volume-slider')?.value || '',
			feedbackClass: Boolean(tv?.el.classList.contains('is-volume-feedback')),
			visibility: style?.visibility || '',
			opacity: Number(style?.opacity),
			expanded: document.querySelector('.is-volume')?.getAttribute('aria-expanded'),
		};
	})()` );
	await videoGuest.executeJavaScript( `document.dispatchEvent(new KeyboardEvent('keydown', {
		code: 'ArrowUp',
		key: 'ArrowUp',
		bubbles: true,
		cancelable: true,
	}))` );
	await wait( 300 );
	const volumeFeedbackUp = await window.webContents.executeJavaScript( `(() => {
		const tv = window.__anchorTv;
		const popover = document.querySelector('.gm-bili-volume-popover');
		const style = popover ? getComputedStyle(popover) : null;
		return {
			volume: Number(tv?._playback?.volume),
			slider: document.querySelector('.gm-bili-volume-slider')?.value || '',
			feedbackClass: Boolean(tv?.el.classList.contains('is-volume-feedback')),
			visibility: style?.visibility || '',
		};
	})()` );
	await wait( 1000 );
	const volumeFeedbackHidden = await window.webContents.executeJavaScript( `(() => {
		const tv = window.__anchorTv;
		const popover = document.querySelector('.gm-bili-volume-popover');
		return {
			feedbackClass: tv?.el.classList.contains('is-volume-feedback'),
			hidden: popover ? getComputedStyle(popover).visibility === 'hidden' : false,
			expanded: document.querySelector('.is-volume')?.getAttribute('aria-expanded'),
		};
	})()` );
	await videoGuest.executeJavaScript( `document.dispatchEvent(new KeyboardEvent('keydown', {
		code: 'Space',
		key: ' ',
		bubbles: true,
		cancelable: true,
	}))` );
	await wait( 350 );
	const pausedByShortcut = await window.webContents.executeJavaScript(
		'Boolean(window.__anchorTv?._playback?.paused)',
	);
	await videoGuest.executeJavaScript( `document.dispatchEvent(new KeyboardEvent('keydown', {
		code: 'Space',
		key: ' ',
		bubbles: true,
		cancelable: true,
	}))` );
	await wait( 350 );
	const resumedByShortcut = ! await window.webContents.executeJavaScript(
		'Boolean(window.__anchorTv?._playback?.paused)',
	);
	if ( seekShortcutState.currentTime < timeBeforeShortcut + 1
		|| seekShortcutState.paused
		|| Math.abs( volumeFeedbackDown.volume - 0.9 ) > 0.02
		|| volumeFeedbackDown.slider !== '90'
		|| ! volumeFeedbackDown.feedbackClass
		|| volumeFeedbackDown.visibility !== 'visible'
		|| volumeFeedbackDown.expanded !== 'true'
		|| Math.abs( volumeFeedbackUp.volume - 1 ) > 0.02
		|| volumeFeedbackUp.slider !== '100'
		|| ! volumeFeedbackUp.feedbackClass
		|| volumeFeedbackUp.visibility !== 'visible'
		|| volumeFeedbackHidden.feedbackClass
		|| volumeFeedbackHidden.expanded !== 'false'
		|| ! pausedByShortcut
		|| ! resumedByShortcut ) {
		throw new Error( `Local video shortcuts failed: ${ JSON.stringify( {
			timeBeforeShortcut,
			seekShortcutState,
			volumeFeedbackDown,
			volumeFeedbackUp,
			volumeFeedbackHidden,
			pausedByShortcut,
			resumedByShortcut,
		} ) }` );
	}
	const transitionState = await window.webContents.executeJavaScript( `(() => {
		const tv = window.__anchorTv;
		tv.nextPage();
		const style = getComputedStyle(tv.iframe);
		return {
			loaded: Boolean(tv._loaded),
			switchingVisible: Boolean(tv.switching && !tv.switching.hidden
				&& tv.switching.classList.contains('is-visible')),
			switchingTitle: tv.switchingTitle?.textContent || '',
			frameVisibility: style.visibility,
			frameOpacity: Number(style.opacity),
		};
	})()` );
	let nextState = null;
	for ( let attempt = 0; attempt < 160; attempt ++ ) {

		nextState = await window.webContents.executeJavaScript( `(() => {
			const tv = window.__anchorTv;
			const video = tv?._playback;
			return {
				platform: tv?._platform || '',
				localPath: tv?.localPath || '',
				loaded: Boolean(tv?._loaded),
				width: Number(video?.width) || 0,
				height: Number(video?.height) || 0,
				currentTime: Number(video?.currentTime) || 0,
				paused: Boolean(video?.paused),
				title: tv?.currentVideoTitle?.() || '',
				switchingHidden: Boolean(tv?.switching?.hidden),
			};
		})()` );
		if ( nextState.platform === 'local'
			&& nextState.localPath
			&& nextState.localPath !== selectedPath
			&& nextState.loaded
			&& nextState.width > 0
			&& nextState.height > 0
			&& ! nextState.paused ) break;
		await wait( 150 );

	}
	if ( nextState?.localPath === selectedPath
		|| ! nextState?.loaded
		|| nextState.width <= 0
		|| ! nextState.switchingHidden ) {
		throw new Error( `Local collection did not advance: ${ JSON.stringify( nextState ) }` );
	}
	if ( transitionState.loaded
		|| ! transitionState.switchingVisible
		|| ! transitionState.switchingTitle.includes( '第2集' )
		|| transitionState.frameVisibility !== 'hidden' ) {
		throw new Error( `Local transition revealed the next surface too early: ${ JSON.stringify( transitionState ) }` );
	}
	console.log( JSON.stringify( {
		ok: true,
		first: tvState,
		emptyCurtainToggle,
		shortcuts: {
			timeBeforeShortcut,
			seekShortcutState,
			volumeFeedbackDown,
			volumeFeedbackUp,
			volumeFeedbackHidden,
			pausedByShortcut,
			resumedByShortcut,
		},
		transition: transitionState,
		next: nextState,
	} ) );
	window.close();
	setTimeout( () => app.exit( 0 ), 800 );

}

function currentDisplay() {

	const bounds = mainWindow?.getBounds?.();
	return screen.getDisplayNearestPoint( {
		x: bounds ? bounds.x + Math.floor( bounds.width / 2 ) : 0,
		y: bounds ? bounds.y + Math.floor( bounds.height / 2 ) : 0,
	} );

}

function clampMiniPosition( position ) {

	const display = screen.getDisplayNearestPoint( {
		x: position.x + Math.floor( MINI_SIZE / 2 ),
		y: position.y + Math.floor( MINI_SIZE / 2 ),
	} );
	return {
		x: Math.max( display.workArea.x,
			Math.min( display.workArea.x + display.workArea.width - MINI_SIZE, position.x ) ),
		y: Math.max( display.workArea.y,
			Math.min( display.workArea.y + display.workArea.height - MINI_SIZE, position.y ) ),
	};

}

function preferredPosition( display, width, height ) {

	if ( anchorX === null || anchorY === null ) {

		anchorX = display.workArea.x + display.workArea.width - MINI_SIZE - 18;
		anchorY = display.workArea.y + 18;

	}
	const maxX = display.workArea.x + display.workArea.width - width;
	const maxY = display.workArea.y + display.workArea.height - height;
	return {
		x: Math.max( display.workArea.x, Math.min( maxX, anchorX ) ),
		y: Math.max( display.workArea.y, Math.min( maxY, anchorY ) ),
	};

}

function expandedHeightForWidth( width ) {

	return Math.round( width * 9 / 16 ) + 30;

}

function currentWindowStateSnapshot() {

	const state = { x: anchorX, y: anchorY };
	if ( Number.isSafeInteger( customWidth ) ) {

		state.width = customWidth;
		state.height = expandedHeightForWidth( customWidth );

	}
	return state;

}

function saveWindowState() {

	if ( anchorX === null || anchorY === null ) return Promise.resolve( false );
	return windowState.save( currentWindowStateSnapshot() ).catch( error => {

		console.warn( `Anchor TV window state save failed: ${ error.message }` );
		return false;

	} );

}

function applyWindowState( state, { restoringFullscreen = false } = {} ) {

	if ( ! mainWindow || mainWindow.isDestroyed() ) return;
	displayState = Object.freeze( {
		hidden: Boolean( state?.hidden ),
		mini: Boolean( state?.mini ),
		fullscreen: Boolean( state?.fullscreen ),
		widthTier: Math.max( 0, Math.min( WIDTH_RATIOS.length - 1, Number( state?.widthTier ) || 0 ) ),
	} );
	if ( displayState.hidden ) {

		mainWindow.hide();
		return;

	}
	const display = currentDisplay();
	if ( displayState.fullscreen ) {

		if ( ! preFullscreenBounds ) preFullscreenBounds = mainWindow.getBounds();
		mainWindow.setBounds( display.bounds );
		return;

	}
	if ( restoringFullscreen && preFullscreenBounds ) {

		mainWindow.setBounds( preFullscreenBounds );
		preFullscreenBounds = null;
		return;

	}
	preFullscreenBounds = null;
	if ( displayState.mini ) {

		const current = mainWindow.getBounds();
		anchorX = current.x;
		anchorY = current.y;
		mainWindow.setBounds( { x: current.x, y: current.y, width: MINI_SIZE, height: MINI_SIZE } );
		return;

	}
	const ratioWidth = Math.max( 430, Math.round( display.workArea.width * WIDTH_RATIOS[ displayState.widthTier ] ) );
	const width = customWidth === null
		? ratioWidth
		: Math.max( 320, Math.min( Math.round( display.workArea.width * 0.9 ), Math.round( customWidth ) ) );
	const height = expandedHeightForWidth( width );
	const position = preferredPosition( display, width, height );
	anchorX = position.x;
	anchorY = position.y;
	mainWindow.setBounds( { ...position, width, height } );

}

function sendInputLockState() {

	if ( ! mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed() ) return;
	mainWindow.webContents.send( 'anchor-tv:input-lock-changed', inputLocked );

}

function syncInputLockTrayState() {

	const item = trayMenu?.getMenuItemById( 'toggle-input-lock' );
	if ( item ) item.label = inputLocked ? '解除鼠标穿透' : '锁定鼠标穿透';
	tray?.setToolTip( inputLocked ? 'Anchor TV（鼠标穿透已锁定）' : 'Anchor TV' );

}

function setInputLocked( next ) {

	if ( ! mainWindow || mainWindow.isDestroyed() ) return inputLocked;
	const locked = Boolean( next );
	try {

		// Do not forward mouse moves: the overlay must stay visually inert while the
		// game below receives both hover and click input.
		mainWindow.setIgnoreMouseEvents( locked );

	} catch ( error ) {

		console.warn( `Anchor TV input lock unavailable: ${ error.message }` );
		return inputLocked;

	}
	inputLocked = locked;
	if ( inputLocked ) {

		resizeState = null;
		windowMoveState = null;

	}
	sendInputLockState();
	syncInputLockTrayState();
	return inputLocked;

}

function toggleInputLock() {

	return setInputLocked( ! inputLocked );

}

function registerInputLockShortcut() {

	if ( inputLockShortcutRegistered ) return true;
	inputLockShortcutRegistered = globalShortcut.register( INPUT_LOCK_ACCELERATOR, toggleInputLock );
	if ( inputLockShortcutRegistered ) {

		console.log( `Anchor TV input lock shortcut: ${ INPUT_LOCK_ACCELERATOR }` );

	} else {

		console.warn( `Anchor TV input lock shortcut unavailable: ${ INPUT_LOCK_ACCELERATOR }` );

	}
	return inputLockShortcutRegistered;

}

function createMainWindow( rendererUrl ) {

	rendererOrigin = new URL( rendererUrl ).origin;
	const display = screen.getPrimaryDisplay();
	const saved = anchorX === null || anchorY === null
		? null : clampMiniPosition( { x: anchorX, y: anchorY } );
	const x = saved?.x ?? display.workArea.x + display.workArea.width - MINI_SIZE - 18;
	const y = saved?.y ?? display.workArea.y + 18;
	anchorX = x;
	anchorY = y;
	const window = new BrowserWindow( {
		x,
		y,
		width: MINI_SIZE,
		height: MINI_SIZE,
		show: false,
		frame: false,
		transparent: true,
		backgroundColor: '#00000000',
		icon: appIconPath,
		resizable: false,
		maximizable: false,
		minimizable: false,
		closable: false,
		skipTaskbar: true,
		hasShadow: false,
		alwaysOnTop: true,
		title: 'Anchor TV',
		webPreferences: {
			preload: tvPreload,
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			webviewTag: true,
			spellcheck: false,
			backgroundThrottling: false,
		},
	} );
	mainWindow = window;
	window.setAlwaysOnTop( true, 'screen-saver' );
	Menu.setApplicationMenu( null );
	window.setMenuBarVisibility( false );
	installWebviewPolicy( window );
	window.webContents.setWindowOpenHandler( ( { url } ) => {

		if ( /^https?:/i.test( url ) ) void shell.openExternal( url );
		return { action: 'deny' };

	} );
	window.once( 'ready-to-show', () => {

		if ( ! smokeTest ) window.showInactive();
		window.setAlwaysOnTop( true, 'screen-saver' );

	} );
	window.on( 'closed', () => {

		if ( mainWindow === window ) {

			mainWindow = null;
			inputLocked = false;
			syncInputLockTrayState();

		}

	} );
	window.on( 'moved', () => {

		if ( window.isDestroyed() || displayState.mini || displayState.fullscreen ) return;
		const bounds = window.getBounds();
		anchorX = bounds.x;
		anchorY = bounds.y;

	} );
	window.webContents.on( 'did-finish-load', sendInputLockState );
	const loadUrl = new URL( rendererUrl );
	if ( smokeTest ) loadUrl.searchParams.set( 'smoke-test', '1' );
	void window.loadURL( loadUrl.href );
	if ( smokeTest ) {

		const timeout = setTimeout( () => {

			console.error( 'Anchor TV smoke test timed out' );
			app.exit( 1 );

		}, 20000 );
		window.webContents.once( 'did-finish-load', async () => {

			try {

				if ( localSmokeTest ) {

					clearTimeout( timeout );
					await runLocalVideoSmokeTest( window );
					return;

				}
				let state = null;
				for ( let attempt = 0; attempt < 80; attempt ++ ) {

					state = await window.webContents.executeJavaScript( `(() => {
						const tv = window.__anchorTv;
						const element = tv?.el;
						const logo = element?.querySelector('.gm-bili-mini-logo');
						const logoRect = logo?.getBoundingClientRect();
						return {
							ready: Boolean(tv && element?.isConnected),
							mini: Boolean(element?.classList.contains('is-mini')),
							webview: Boolean(document.querySelector('webview')),
							width: window.innerWidth,
							height: window.innerHeight,
							logoWidth: logoRect?.width || 0,
							logoHeight: logoRect?.height || 0,
							logoTransform: logo ? getComputedStyle(logo).transform : '',
						};
					})()` );
					if ( state.ready && state.mini ) break;
					await new Promise( resolveWait => setTimeout( resolveWait, 100 ) );

				}
				const miniClick = await window.webContents.executeJavaScript( `(async () => {
					const tv = window.__anchorTv;
					const frame = document.querySelector('webview');
					const beforeSrc = frame?.getAttribute('src') || '';
					tv.el.querySelector('.gm-bili-mini-logo')?.click();
					for (let attempt = 0; attempt < 20 && !tv.playbackState.paused; attempt ++) {
						await new Promise(resolveWait => setTimeout(resolveWait, 100));
					}
					const menu = document.querySelector('.anchor-tv-video-list');
					const result = {
						expanded: !tv.el.classList.contains('is-mini'),
						listOpen: Boolean(menu && !menu.hidden),
						beforeSrc,
						afterSrc: document.querySelector('webview')?.getAttribute('src') || '',
						paused: tv.playbackState.paused,
						autoplay: tv._autoplay,
					};
					if (menu && !menu.hidden) document.querySelector('.anchor-tv-picker-button')?.click();
					tv._mini = true;
					tv.el.classList.add('is-mini');
					tv.host.classList.add('has-bilibili-mini');
					tv._emitDisplayState();
					await new Promise(resolveWait => setTimeout(resolveWait, 100));
					return result;
				})()` );
				const miniMove = await window.webContents.executeJavaScript( `(async () => {
					const beforeX = window.screenX;
					const beforeY = window.screenY;
					const beforeWidth = window.innerWidth;
					const beforeHeight = window.innerHeight;
					window.anchorTv.beginWindowMove(beforeX, beforeY);
					window.anchorTv.updateWindowMove(beforeX + 18, beforeY + 12);
					window.anchorTv.endWindowMove();
					await new Promise(resolveWait => setTimeout(resolveWait, 100));
					return {
						beforeX,
						beforeY,
						afterX: window.screenX,
						afterY: window.screenY,
						width: window.innerWidth,
						height: window.innerHeight,
						beforeWidth,
						beforeHeight,
					};
				})()` );
				const persistedMini = await windowState.load();
				const screenshotDir = process.env.ANCHOR_TV_SMOKE_SCREENSHOT_DIR?.trim()
					|| app.getPath( 'temp' );
				if ( smokeScreenshot ) {

					await mkdir( screenshotDir, { recursive: true } );
					const image = await window.webContents.capturePage();
					await writeFile( join( screenshotDir, 'anchor-tv-mini.png' ), image.toPNG() );

				}
				const expanded = await window.webContents.executeJavaScript( `(async () => {
					const tv = window.__anchorTv;
					tv.el.hidden = false;
					tv.el.classList.remove('is-mini');
					tv._mini = false;
					window.anchorTv.setDisplayState({
						hidden: false,
						mini: false,
						fullscreen: false,
						widthTier: 2,
					});
					await new Promise(resolveWait => setTimeout(resolveWait, 250));
					const initialWidth = window.innerWidth;
					const initialHeight = window.innerHeight;
					// Smoke writes its resized width back to the shared window state. Keep the
					// repeatable test above both the 320px floor and the >400px expansion check.
					const resizeDelta = initialWidth < 560 ? 120 : -120;
					window.anchorTv.beginWindowResize('right', 1000);
					window.anchorTv.updateWindowResize(1000 + resizeDelta);
					window.anchorTv.endWindowResize();
					await new Promise(resolveWait => setTimeout(resolveWait, 120));
					const resizedWidth = window.innerWidth;
					const resizedHeight = window.innerHeight;
					const expectedHeight = Math.round((resizedWidth * 9 / 16) + 30);
					const dispatchKey = options => window.dispatchEvent(new KeyboardEvent('keydown', {
						bubbles: true,
						cancelable: true,
						...options,
					}));
					dispatchKey({ code: 'KeyH', key: 'h', ctrlKey: true });
					await new Promise(resolveWait => setTimeout(resolveWait, 40));
					const fullscreenWithoutClick = tv.el.classList.contains('is-tv-fullscreen');
					tv.el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
					dispatchKey({ code: 'KeyH', key: 'h', ctrlKey: true });
					await new Promise(resolveWait => setTimeout(resolveWait, 80));
					const ctrlHEntered = tv.el.classList.contains('is-tv-fullscreen');
					dispatchKey({ code: 'KeyH', key: 'h', ctrlKey: true });
					await new Promise(resolveWait => setTimeout(resolveWait, 80));
					const ctrlHExited = !tv.el.classList.contains('is-tv-fullscreen');
					dispatchKey({ code: 'KeyH', key: 'h', ctrlKey: true });
					await new Promise(resolveWait => setTimeout(resolveWait, 80));
					dispatchKey({ code: 'Escape', key: 'Escape' });
					await new Promise(resolveWait => setTimeout(resolveWait, 80));
					const escapeExited = !tv.el.classList.contains('is-tv-fullscreen');
					const widthTierBefore = tv.widthTier;
					dispatchKey({ code: 'KeyO', key: 'o' });
					dispatchKey({ code: 'Equal', key: '=' });
					dispatchKey({ code: 'Minus', key: '-' });
					await new Promise(resolveWait => setTimeout(resolveWait, 30));
					const removedShortcutsIgnored = !tv.el.classList.contains('is-mini') && tv.widthTier === widthTierBefore;
					const picker = document.querySelector('.anchor-tv-picker-button');
					const fullscreen = document.querySelector('.is-fullscreen');
					const menu = document.querySelector('.anchor-tv-video-list');
					const dragRegion = document.querySelector('.anchor-tv-drag-region');
					const leftResize = document.querySelector('.anchor-tv-resize-handle.is-left');
					const rightResize = document.querySelector('.anchor-tv-resize-handle.is-right');
					const volumeSlider = document.querySelector('.gm-bili-volume-slider');
					const volumeValue = document.querySelector('.gm-bili-volume-value');
					const tvRect = tv.el.querySelector('.gm-bili-tv').getBoundingClientRect();
					const dragRect = dragRegion?.getBoundingClientRect();
					const dragAlignsPlayerTop = Boolean( dragRect && Math.abs( dragRect.bottom - tvRect.top ) <= 1 );
					const dragStyle = dragRegion ? getComputedStyle(dragRegion) : null;
					const leftResizeStyle = leftResize ? getComputedStyle(leftResize) : null;
					const rightResizeStyle = rightResize ? getComputedStyle(rightResize) : null;
					const tvStyle = getComputedStyle(tv.el.querySelector('.gm-bili-tv'));
					const glintStyle = getComputedStyle(tv.el.querySelector('.gm-bili-glint'));
					const unitPx = Number.parseFloat(tvStyle.getPropertyValue('--tw-u')) || 1;
					const tvBorderRadius = Number.parseFloat(tvStyle.borderTopLeftRadius) || 0;
					const expectedBorderRadius = Math.abs(tvBorderRadius - 9 * unitPx) <= 1;
					const pausedBeforeDoubleClick = tv.playbackState.paused;
					tv._handleElectronMessage({ type: 'player-toggle-playback' });
					const pausedAfterFirstDoubleClick = tv.playbackState.paused;
					tv._handleElectronMessage({ type: 'player-toggle-playback' });
					const pausedAfterSecondDoubleClick = tv.playbackState.paused;
					const collapsedDragAppRegion = dragRegion ? getComputedStyle(dragRegion).getPropertyValue('-webkit-app-region').trim() : '';
					const controls = document.querySelector('.gm-bili-controls');
					if (controls) {
						controls.style.opacity = '1';
						controls.style.visibility = 'visible';
						controls.style.pointerEvents = 'auto';
						controls.style.transform = 'translateY(0)';
						controls.style.transition = 'none';
					}
					tv._playback.volume = 0.65;
					tv._playback.muted = true;
					tv._syncPlaybackControls();
					const mutedVolumeSlider = volumeSlider?.value || '';
					const mutedVolumeText = volumeValue?.textContent || '';
					tv._playback.muted = false;
					tv._syncPlaybackControls();
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					const pickerRect = picker?.getBoundingClientRect();
					const hitAt = rect => rect ? document.elementFromPoint(
						rect.left + rect.width / 2,
						rect.top + rect.height / 2,
					) : null;
					const pickerHit = hitAt(pickerRect);
					const pickerHitTag = pickerHit ? pickerHit.tagName + '.' + String(pickerHit.className || '') : '';
					const pickerHitTarget = Boolean(pickerHit?.closest?.('.anchor-tv-picker-button'));
					const afterFullscreen = picker?.previousElementSibling === fullscreen;
					const pickerIcon = Boolean(picker?.querySelector('svg'));
					picker?.click();
					await new Promise(resolveWait => setTimeout(resolveWait, 30));
					const pickerOpen = Boolean(menu && !menu.hidden);
					const menuRect = menu?.getBoundingClientRect();
					const menuHit = hitAt(menuRect);
					const menuClickable = Boolean(menuHit?.closest?.('.anchor-tv-video-list'));
					const collectionGroup = menu?.querySelector('.anchor-tv-video-list-group');
					const collectionButton = collectionGroup?.querySelector('.anchor-tv-video-list-group-button');
					const collectionChildren = collectionGroup?.querySelector('.anchor-tv-video-list-children');
					const collectionItem = collectionChildren?.querySelector('.anchor-tv-video-list-item');
					const collectionCount = collectionButton?.querySelector('.anchor-tv-video-list-count');
					const collectionChevron = collectionButton?.querySelector('.anchor-tv-video-list-chevron');
					const collectionCountRect = collectionCount?.getBoundingClientRect();
					const collectionChevronRect = collectionChevron?.getBoundingClientRect();
					const collectionMetaAligned = Boolean(collectionCountRect && collectionChevronRect
						&& Math.abs(
							(collectionCountRect.top + collectionCountRect.height / 2)
							- (collectionChevronRect.top + collectionChevronRect.height / 2),
						) <= 1);
					const collectionCollapsedByDefault = collectionButton?.getAttribute('aria-expanded') === 'false'
						&& Boolean(collectionChildren?.hidden);
					const collectionCountMatches = Number(collectionCount?.textContent)
						=== collectionChildren?.querySelectorAll('.anchor-tv-video-list-item').length;
					const collectionTitleBefore = tv.currentVideoTitle();
					const collectionGroupTitle = collectionButton?.querySelector('.anchor-tv-video-list-title')?.textContent || '';
					const collectionItemTitle = collectionItem?.querySelector('.anchor-tv-video-list-title')?.textContent || '';
					const collectionSourceTitle = collectionItem?.source?.title || '';
					collectionButton?.click();
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					const collectionExpanded = collectionButton?.getAttribute('aria-expanded') === 'true'
						&& Boolean(collectionChildren && !collectionChildren.hidden);
					const collectionExpandKeptListOpen = Boolean(menu && !menu.hidden);
					const collectionExpandDidNotPlay = tv.currentVideoTitle() === collectionTitleBefore;
					collectionItem?.click();
					await new Promise(resolveWait => setTimeout(resolveWait, 80));
					const collectionItemStartedPlayback = Boolean(menu?.hidden);
					const collectionCompositeTitle = tv.currentVideoTitle();
					const expectedCollectionTitle = collectionSourceTitle
						? collectionItemTitle.startsWith(collectionSourceTitle)
							? collectionItemTitle
							: collectionSourceTitle + collectionItemTitle
						: collectionItemTitle;
					const collectionTitleCombined = collectionCompositeTitle === expectedCollectionTitle;
					const collectionHeadingUsesItemTitles = collectionGroupTitle === '枪火、意外';
					const curtainEntry = tv.playlist.find(entry => entry.title === '坠落');
					curtainEntry && tv.selectSource(curtainEntry.source, {
						autoplay: false,
						itemIndex: curtainEntry.itemIndex,
					});
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					tv._setKeyboardActive(true);
					const configuredCurtain = {
						platform: tv._platform,
						top: Number(tv.screen.dataset.curtainTop),
						bottom: Number(tv.screen.dataset.curtainBottom),
						clipPath: tv.iframe.style.clipPath,
						open: tv._curtainOpen,
						handleAbsent: document.querySelector('.gm-bili-curtain-handle') === null,
					};
					dispatchKey({ code: 'KeyY', key: 'y', ctrlKey: true });
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					const curtainClosed = {
						open: tv._curtainOpen,
						state: tv.screen.dataset.curtain,
						clipPath: tv.iframe.style.clipPath,
					};
					dispatchKey({ code: 'KeyY', key: 'y', ctrlKey: true });
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					const curtainReopened = {
						open: tv._curtainOpen,
						state: tv.screen.dataset.curtain,
						clipPath: tv.iframe.style.clipPath,
					};
					picker?.click();
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					tv.screen.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					const listClosesOnTvClick = Boolean(menu?.hidden);
					picker?.click();
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					tv._handleElectronMessage({ type: 'player-focus' });
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					const listClosesOnPlayerClick = Boolean(menu?.hidden);
					tv._handleElectronMessage({
						type: 'state',
						attached: false,
						playbackId: tv._playbackId,
						width: 1920,
						height: 1040,
						quality: 80,
						currentTime: 0,
						duration: 100,
						paused: true,
						muted: false,
						volume: 1,
					});
					await new Promise(resolveWait => setTimeout(resolveWait, 20));
					const cinematicQualityLabel = tv.qualityCurrent.textContent;
					const cinematicQualitySelected = tv._platform === 'local'
						? getComputedStyle(tv.qualityControl).display === 'none' && cinematicQualityLabel === '1080P'
						: document.querySelector('[data-quality="80"]')?.classList.contains('is-current');
					tv._handleElectronMessage({ type: 'context-menu', x: 300, y: 180 });
					await new Promise(resolveWait => setTimeout(resolveWait, 30));
					const contextMenu = document.querySelector('.anchor-tv-context-menu');
					const contextMenuItem = contextMenu?.querySelector('.anchor-tv-context-menu-item');
					const contextMenuRect = contextMenu?.getBoundingClientRect();
					const contextMenuStyle = contextMenu ? getComputedStyle(contextMenu) : null;
					const contextMenuItemStyle = contextMenuItem ? getComputedStyle(contextMenuItem) : null;
					const contextMenuOpen = Boolean(contextMenu && !contextMenu.hidden);
					const contextMenuLabel = contextMenuItem?.textContent?.trim() || '';
					const contextMenuPaddingLeft = Number.parseFloat(contextMenuItemStyle?.paddingLeft || '0') || 0;
					const contextMenuWidth = contextMenuRect?.width || 0;
					contextMenuItem?.click();
					await new Promise(resolveWait => setTimeout(resolveWait, 100));
					const contextMenuLocked = tv.el.classList.contains('is-input-locked');
					const contextMenuDismissed = Boolean(contextMenu?.hidden);
					return {
						width: window.innerWidth,
						height: window.innerHeight,
						initialWidth,
						initialHeight,
						resizedWidth,
						resizedHeight,
						resizeDelta,
						expectedHeight,
						resizePreservedRatio: Math.abs(resizedHeight - expectedHeight) <= 1,
						fullscreenWithoutClick,
						ctrlHEntered,
						ctrlHExited,
						escapeExited,
						removedShortcutsIgnored,
						pausedBeforeDoubleClick,
						pausedAfterFirstDoubleClick,
						pausedAfterSecondDoubleClick,
						dragRatio: dragRect && tvRect.height ? dragRect.height / tvRect.height * 100 : 0,
						dragAlignsPlayerTop,
						dragAppRegion: dragStyle?.getPropertyValue('-webkit-app-region')?.trim() || '',
						dragCursor: dragStyle?.cursor || '',
						leftResizeCursor: leftResizeStyle?.cursor || '',
						rightResizeCursor: rightResizeStyle?.cursor || '',
						mutedVolumeSlider,
						mutedVolumeText,
						collapsedDragAppRegion,
						filter: getComputedStyle(tv.el).filter,
						tvBoxShadow: tvStyle.boxShadow,
						tvBorderRadius,
						expectedBorderRadius,
						tvBackgroundColor: tvStyle.backgroundColor,
						glintBoxShadow: glintStyle.boxShadow,
						pickerDisplay: picker ? getComputedStyle(picker).display : '',
						videoItems: document.querySelectorAll('.anchor-tv-video-list-item').length,
						settingsButtonAbsent: document.querySelector('.anchor-tv-settings-button') === null,
						settingsPanelAbsent: document.querySelector('.anchor-tv-settings') === null,
						afterFullscreen,
						pickerIcon,
						pickerHitTarget,
						pickerRect: pickerRect ? { x: pickerRect.x, y: pickerRect.y, width: pickerRect.width, height: pickerRect.height } : null,
						pickerHitTag,
						pickerOpen,
						menuClickable,
						collectionCollapsedByDefault,
						collectionCountMatches,
						collectionMetaAligned,
						collectionExpanded,
						collectionExpandKeptListOpen,
						collectionExpandDidNotPlay,
						collectionItemStartedPlayback,
						collectionTitleCombined,
						collectionHeadingUsesItemTitles,
						collectionCompositeTitle,
						configuredCurtain,
						curtainClosed,
						curtainReopened,
						listClosesOnTvClick,
						listClosesOnPlayerClick,
						cinematicQualityLabel,
						cinematicQualitySelected,
						contextMenuOpen,
						contextMenuLabel,
						contextMenuLocked,
						contextMenuDismissed,
						contextMenuPaddingLeft,
						contextMenuWidth,
						contextMenuBackground: contextMenuStyle?.backgroundColor || '',
					};
				})()` );
				expanded.miniMoved = Math.abs( miniMove.afterX - miniMove.beforeX - 18 ) <= 1
					&& Math.abs( miniMove.afterY - miniMove.beforeY - 12 ) <= 1;
				expanded.miniMoveKeptSize = miniMove.width === miniMove.beforeWidth
					&& miniMove.height === miniMove.beforeHeight;
				expanded.miniClickExpanded = miniClick.expanded;
				expanded.miniClickListOpen = miniClick.listOpen;
				expanded.miniClickBeforeSrc = miniClick.beforeSrc;
				expanded.miniClickAfterSrc = miniClick.afterSrc;
				expanded.miniClickPaused = miniClick.paused;
				expanded.miniClickAutoplay = miniClick.autoplay;
				expanded.miniClickAvoidedDefaultPlayback = miniClick.beforeSrc === 'about:blank'
					&& miniClick.afterSrc !== 'about:blank'
					&& miniClick.paused
					&& miniClick.autoplay === false;
				expanded.launchMini = { x: miniMove.beforeX, y: miniMove.beforeY };
				expanded.persistedMini = persistedMini;
				await windowState.flush();
				const persistedExpanded = await windowState.load();
				if ( smokeScreenshot ) {

					const image = await window.webContents.capturePage();
					await writeFile( join( screenshotDir, 'anchor-tv-expanded.png' ), image.toPNG() );

				}
				const inputLockShortcut = inputLockShortcutRegistered;
				const lockedByShortcutTarget = setInputLocked( true );
				await new Promise( resolveWait => setTimeout( resolveWait, 80 ) );
				const inputLockedView = await window.webContents.executeJavaScript( `(() => {
					const root = document.querySelector('.anchor-tv-window');
					const picker = document.querySelector('.anchor-tv-picker-button');
					const menu = document.querySelector('.anchor-tv-video-list');
					const controls = document.querySelector('.gm-bili-controls');
					const progressEdge = document.querySelector('.gm-bili-progress-edge');
					const title = document.querySelector('.gm-bili-title');
					const pickerStyle = picker ? getComputedStyle(picker) : null;
					const controlsStyle = controls ? getComputedStyle(controls) : null;
					const progressStyle = progressEdge ? getComputedStyle(progressEdge) : null;
					const titleStyle = title ? getComputedStyle(title) : null;
					return {
						classApplied: Boolean(root?.classList.contains('is-input-locked')),
						pickerExpanded: picker?.getAttribute('aria-expanded'),
						menuHidden: Boolean(menu?.hidden),
						pickerVisibility: pickerStyle?.visibility || '',
						pickerPointerEvents: pickerStyle?.pointerEvents || '',
						controlsVisibility: controlsStyle?.visibility || '',
						controlsPointerEvents: controlsStyle?.pointerEvents || '',
						progressVisibility: progressStyle?.visibility || '',
						progressPointerEvents: progressStyle?.pointerEvents || '',
						titleVisibility: titleStyle?.visibility || '',
					};
				})()` );
				const unlockedByShortcutTarget = setInputLocked( false );
				await new Promise( resolveWait => setTimeout( resolveWait, 50 ) );
				const inputUnlockedView = await window.webContents.executeJavaScript( `(() => {
					const root = document.querySelector('.anchor-tv-window');
					return {
						classRemoved: Boolean(root && !root.classList.contains('is-input-locked')),
					};
				})()` );
				const mediaControlBefore = await window.webContents.executeJavaScript(
					'Number(window.__anchorTv?.controlSnapshot?.().volumePercent) || 0',
				);
				const mediaControlDelta = mediaControlBefore >= 5 ? - 5 : 5;
				const mediaControlResponse = await fetch( `${ snapshotServer.url }/api/tv/control`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-Anchor-Control-Token': mediaControlToken,
					},
					body: JSON.stringify( {
						requestId: 'tv-smoke-control',
						action: 'ADJUST_VOLUME',
						deltaPercent: mediaControlDelta,
					} ),
				} );
				const mediaControlResult = await mediaControlResponse.json();
				const pauseControlResponse = await fetch( `${ snapshotServer.url }/api/tv/control`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-Anchor-Control-Token': mediaControlToken,
					},
					body: JSON.stringify( {
						requestId: 'tv-smoke-pause',
						action: 'PAUSE',
					} ),
				} );
				const pauseControlResult = await pauseControlResponse.json();
				const resumeControlResponse = await fetch( `${ snapshotServer.url }/api/tv/control`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-Anchor-Control-Token': mediaControlToken,
					},
					body: JSON.stringify( {
						requestId: 'tv-smoke-resume',
						action: 'RESUME',
					} ),
				} );
				const resumeControlResult = await resumeControlResponse.json();
				await fetch( `${ snapshotServer.url }/api/tv/control`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-Anchor-Control-Token': mediaControlToken,
					},
					body: JSON.stringify( {
						requestId: 'tv-smoke-restore',
						action: 'SET_VOLUME',
						volumePercent: mediaControlBefore,
					} ),
				} );
				const mediaControlSmoke = {
					responseOk: mediaControlResponse.ok,
					status: mediaControlResult.status,
					pauseStatus: pauseControlResult.status,
					resumeStatus: resumeControlResult.status,
					before: mediaControlBefore,
					after: Number( mediaControlResult.playback?.volumePercent ),
				};
				const response = await fetch( `${ snapshotServer.url }/api/tv/health` );
				const health = await response.json();
				const trayExit = trayMenu?.getMenuItemById( 'quit-anchor-tv' );
				const trayLabels = trayMenu?.items.map( item => item.label ) || [];
				const pauseMenu = trayMenu?.items.find( item => item.label === '兼容游戏暂停' );
				const pauseAdapterLabels = pauseMenu?.submenu?.items.map( item => item.label ) || [];
				const inputLockMenuType = trayMenu?.getMenuItemById( 'toggle-input-lock' )?.type;
				const passed = state?.ready && state.mini && state.webview && health.ok
					&& mediaControlSmoke.responseOk && mediaControlSmoke.status === 'APPLIED'
					&& mediaControlSmoke.pauseStatus === 'APPLIED'
					&& mediaControlSmoke.resumeStatus === 'APPLIED'
					&& Math.abs( mediaControlSmoke.after
						- Math.max( 0, Math.min( 100, mediaControlSmoke.before + mediaControlDelta ) ) ) < 0.01
					&& state.width === 55 && state.height === 55
					&& state.logoWidth > 50 && state.logoHeight > 50
					&& state.logoTransform === 'none'
					&& expanded.width > 400 && expanded.pickerDisplay !== 'none'
					&& Math.abs( expanded.resizedWidth - expanded.initialWidth ) >= 80
					&& expanded.resizePreservedRatio
					&& expanded.miniMoved && expanded.miniMoveKeptSize
					&& expanded.miniClickExpanded && ! expanded.miniClickListOpen
					&& expanded.miniClickAvoidedDefaultPlayback
					&& persistedMini?.x === miniMove.afterX && persistedMini?.y === miniMove.afterY
					&& persistedExpanded?.width === expanded.resizedWidth
					&& !expanded.fullscreenWithoutClick
					&& expanded.ctrlHEntered && expanded.ctrlHExited && expanded.escapeExited
					&& expanded.removedShortcutsIgnored
					&& expanded.pausedAfterFirstDoubleClick !== expanded.pausedBeforeDoubleClick
					&& expanded.pausedAfterSecondDoubleClick === expanded.pausedBeforeDoubleClick
					&& expanded.dragAlignsPlayerTop && expanded.dragAppRegion === 'drag'
					&& expanded.dragCursor === 'grab'
					&& expanded.leftResizeCursor === 'ew-resize' && expanded.rightResizeCursor === 'ew-resize'
					&& expanded.mutedVolumeSlider === '0' && expanded.mutedVolumeText === '0'
					&& expanded.collapsedDragAppRegion === 'drag'
					&& expanded.filter === 'none' && expanded.tvBoxShadow === 'none'
					&& expanded.expectedBorderRadius && expanded.glintBoxShadow === 'none'
					&& expanded.tvBackgroundColor === 'rgba(0, 0, 0, 0)'
					&& expanded.videoItems > 0
					&& expanded.settingsButtonAbsent && expanded.settingsPanelAbsent
					&& expanded.afterFullscreen && expanded.pickerIcon
					&& expanded.pickerHitTarget
					&& expanded.pickerOpen && expanded.menuClickable
					&& expanded.collectionCollapsedByDefault && expanded.collectionCountMatches
					&& expanded.collectionMetaAligned
					&& expanded.collectionExpanded && expanded.collectionExpandKeptListOpen
					&& expanded.collectionExpandDidNotPlay && expanded.collectionItemStartedPlayback
					&& expanded.collectionTitleCombined
					&& expanded.collectionHeadingUsesItemTitles
					&& expanded.configuredCurtain.platform === 'bilibili'
					&& expanded.configuredCurtain.top === 9.1
					&& expanded.configuredCurtain.bottom === 5.1
					&& expanded.configuredCurtain.open === true
					&& expanded.configuredCurtain.handleAbsent
					&& expanded.configuredCurtain.clipPath.includes( '9.1%' )
					&& expanded.configuredCurtain.clipPath.includes( '94.9%' )
					&& expanded.curtainClosed.open === false
					&& expanded.curtainClosed.state === '0'
					&& expanded.curtainClosed.clipPath === ''
					&& expanded.curtainReopened.open === true
					&& expanded.curtainReopened.state === '1'
					&& expanded.curtainReopened.clipPath.includes( '9.1%' )
					&& expanded.listClosesOnTvClick && expanded.listClosesOnPlayerClick
					&& expanded.cinematicQualityLabel === '1080P' && expanded.cinematicQualitySelected
					&& inputLockShortcut && lockedByShortcutTarget && ! unlockedByShortcutTarget
					&& inputLockedView.classApplied && inputLockedView.menuHidden
					&& inputLockedView.pickerExpanded === 'false'
					&& inputLockedView.pickerVisibility === 'hidden'
					&& inputLockedView.pickerPointerEvents === 'none'
					&& inputLockedView.controlsVisibility === 'hidden'
					&& inputLockedView.controlsPointerEvents === 'none'
					&& inputLockedView.progressVisibility === 'hidden'
					&& inputLockedView.progressPointerEvents === 'none'
					&& inputLockedView.titleVisibility === 'hidden'
					&& inputUnlockedView.classRemoved
					&& expanded.contextMenuOpen && expanded.contextMenuLabel === '锁定鼠标穿透'
					&& expanded.contextMenuLocked && expanded.contextMenuDismissed
					&& expanded.contextMenuPaddingLeft < 20 && expanded.contextMenuWidth < 180
					&& !trayLabels.includes('显示小电视')
					&& trayLabels.includes('锁定鼠标穿透')
					&& !trayLabels.some( label => label.includes('Ctrl+Alt+T') )
					&& inputLockMenuType === 'normal'
					&& pauseMenu?.submenu?.items.length > 0
					&& pauseAdapterLabels.length > 0
					&& Boolean( trayExit );
				clearTimeout( timeout );
				console.log( JSON.stringify( {
					passed,
					state,
					expanded,
					health,
					mediaControlSmoke,
					inputLock: {
						shortcut: inputLockShortcut,
						locked: inputLockedView,
						unlocked: inputUnlockedView,
					},
					tray: {
						labels: trayLabels,
						pauseAdapters: pauseAdapterLabels,
					},
				} ) );
				if ( passed ) trayExit.click();
				else app.exit( 1 );

			} catch ( error ) {

				clearTimeout( timeout );
				console.error( error );
				app.exit( 1 );

			}

		} );

	}
	return window;

}

function showMainWindow() {

	if ( ! mainWindow || mainWindow.isDestroyed() ) return;
	mainWindow.show();
	mainWindow.setAlwaysOnTop( true, 'screen-saver' );
	mainWindow.focus();

}

function handleTrayClick() {

	if ( inputLocked ) setInputLocked( false );
	showMainWindow();

}

function buildAdapterTraySubmenu() {

	const adapters = adapterHost?.list() || [];
	if ( adapters.length === 0 ) return [ { label: '未安装兼容适配器', enabled: false } ];
	return adapters.map( adapter => ( {
		id: `pause-adapter:${ adapter.id }`,
		label: adapter.status === 'unavailable'
			? `${ adapter.displayName }（不可用）`
			: adapter.displayName,
		type: 'checkbox',
		checked: Boolean( adapter.enabled ),
		click: item => {

			void adapterHost?.setEnabled( adapter.id, item.checked )
				.then( rebuildTrayMenu )
				.catch( error => {

					console.warn( `Anchor TV adapter setting failed: ${ error.message }` );
					rebuildTrayMenu();

				} );

		},
	} ) );

}

function rebuildTrayMenu() {

	trayMenu = Menu.buildFromTemplate( [
		{
			label: '收起为 logo',
			click: () => {

				if ( ! mainWindow ) return;
				mainWindow.webContents.executeJavaScript( 'window.__anchorTv?.enterMini?.()' ).catch( () => {} );
				showMainWindow();

			},
		},
		{
			label: '兼容游戏暂停',
			submenu: buildAdapterTraySubmenu(),
		},
		{ type: 'separator' },
		{
			id: 'toggle-input-lock',
			label: '锁定鼠标穿透',
			type: 'normal',
			click: toggleInputLock,
		},
		{ type: 'separator' },
		{
			id: 'quit-anchor-tv',
			label: '退出',
			click: () => {

				void quitAnchorTv();

			},
		},
	] );
	if ( tray ) tray.setContextMenu( trayMenu );
	return trayMenu;

}

function createTray() {

	const image = nativeImage.createFromPath( trayIconPath );
	if ( image.isEmpty() ) throw new Error( `不能读取 Anchor TV 托盘图标: ${ trayIconPath }` );
	tray = new Tray( image.resize( { width: 20, height: 20 } ) );
	tray.setToolTip( 'Anchor TV' );
	tray.on( 'click', handleTrayClick );
	rebuildTrayMenu();

}

async function quitAnchorTv() {

	if ( shutdownPromise ) return shutdownPromise;
	isQuitting = true;
	shutdownPromise = ( async () => {

		if ( mainWindow && ! mainWindow.isDestroyed() ) {

			await mainWindow.webContents.executeJavaScript( 'window.__anchorTvFlushPlayback?.()' ).catch( () => {} );

		}
		if ( anchorX !== null && anchorY !== null ) {

			await saveWindowState();

		} else {

			await windowState.flush();

		}
		globalShortcut.unregister( INPUT_LOCK_ACCELERATOR );
		inputLockShortcutRegistered = false;
		try {

			await snapshotServer?.close();

		} catch ( error ) {

			console.warn( `Anchor TV snapshot server shutdown failed: ${ error.message }` );

		}
		snapshotServer = null;
		await removeControlDiscovery();
		snapshotSessionId = '';
		try {

			await rendererServer?.close?.();

		} catch ( error ) {

			console.warn( `Anchor TV renderer shutdown failed: ${ error.message }` );

		}
		rendererServer = null;
		tray?.destroy();
		tray = null;
		trayMenu = null;
		if ( mainWindow && ! mainWindow.isDestroyed() ) {

			mainWindow.setIgnoreMouseEvents( false );
			mainWindow.destroy();

		}
		mainWindow = null;
		inputLocked = false;
		app.exit( 0 );

	} )();
	return shutdownPromise;

}

function createDesktopShortcut( shortcutPath = join( app.getPath( 'desktop' ), 'Anchor TV.lnk' ) ) {

	if ( process.platform !== 'win32' ) return null;
	const args = app.isPackaged
		? ''
		: `"${ join( projectRoot, 'electron', 'anchor-tv-main.mjs' ) }" --production`;
	const operation = existsSync( shortcutPath ) ? 'update' : 'create';
	const written = shell.writeShortcutLink( shortcutPath, operation, {
		target: process.execPath,
		args,
		cwd: projectRoot,
		description: 'Anchor TV',
		icon: appIconPath,
		iconIndex: 0,
		appUserModelId: 'com.anchor.tv',
	} );
	return written ? shortcutPath : null;

}

ipcMain.handle( 'tidewater-bilibili:login-status', () => hasBilibiliLogin() );
ipcMain.handle( 'tidewater-bilibili:open-login', () => openBilibiliLogin() );
ipcMain.handle( 'tidewater-bilibili:set-quality', ( _event, qn ) => setBilibiliQuality( Number( qn ) ) );
ipcMain.handle( 'tidewater-bilibili:disable-danmaku', () => disableBilibiliDanmaku() );
ipcMain.handle( 'tidewater-bilibili:set-muted', ( _event, muted ) => setBilibiliMuted( Boolean( muted ) ) );
ipcMain.handle( 'tidewater-bilibili:set-volume', ( _event, volume ) => setBilibiliVolume( Number( volume ) ) );
ipcMain.handle( 'anchor-tv:get-input-lock', () => inputLocked );
ipcMain.handle( 'anchor-tv:lock-input', event => {

	if ( ! mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ) return false;
	return setInputLocked( true );

} );
ipcMain.on( 'anchor-tv:display-state', ( _event, state ) => applyWindowState( state ) );
ipcMain.on( 'anchor-tv:snapshot', ( _event, snapshot ) => {

	snapshotServer?.update( snapshot );

} );
ipcMain.on( 'anchor-tv:window-resize', ( event, payload ) => {

	if ( ! mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ) return;
	if ( displayState.mini || displayState.fullscreen ) return;
	const phase = payload?.phase;
	if ( phase === 'start' ) {

		if ( payload.side !== 'left' && payload.side !== 'right' ) return;
		const screenX = Number( payload.screenX );
		if ( ! Number.isFinite( screenX ) ) return;
		resizeState = {
			side: payload.side,
			startScreenX: screenX,
			bounds: mainWindow.getBounds(),
		};
		return;

	}
	if ( phase === 'move' && resizeState ) {

		const screenX = Number( payload.screenX );
		if ( ! Number.isFinite( screenX ) ) return;
		const display = currentDisplay();
		const delta = screenX - resizeState.startScreenX;
		const requestedWidth = resizeState.side === 'right'
			? resizeState.bounds.width + delta
			: resizeState.bounds.width - delta;
		const width = Math.round( Math.max( 320, Math.min( display.workArea.width * 0.9, requestedWidth ) ) );
		const height = Math.round( width * 9 / 16 ) + 30;
		const x = resizeState.side === 'left'
			? resizeState.bounds.x + resizeState.bounds.width - width
			: resizeState.bounds.x;
		mainWindow.setBounds( { x: Math.round( x ), y: resizeState.bounds.y, width, height } );
		customWidth = width;
		anchorX = Math.round( x );
		anchorY = resizeState.bounds.y;
		return;

	}
	if ( phase === 'end' ) {

		resizeState = null;
		void saveWindowState();

	}

} );
ipcMain.on( 'anchor-tv:window-move', ( event, payload ) => {

	if ( ! mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ) return;
	if ( ! displayState.mini ) return;
	const phase = payload?.phase;
	if ( phase === 'start' ) {

		const screenX = Number( payload.screenX );
		const screenY = Number( payload.screenY );
		if ( ! Number.isFinite( screenX ) || ! Number.isFinite( screenY ) ) return;
		windowMoveState = {
			startScreenX: screenX,
			startScreenY: screenY,
			bounds: mainWindow.getBounds(),
		};
		return;

	}
	if ( phase === 'move' && windowMoveState ) {

		const screenX = Number( payload.screenX );
		const screenY = Number( payload.screenY );
		if ( ! Number.isFinite( screenX ) || ! Number.isFinite( screenY ) ) return;
		const requestedX = windowMoveState.bounds.x + screenX - windowMoveState.startScreenX;
		const requestedY = windowMoveState.bounds.y + screenY - windowMoveState.startScreenY;
		const display = screen.getDisplayNearestPoint( {
			x: requestedX + Math.floor( MINI_SIZE / 2 ),
			y: requestedY + Math.floor( MINI_SIZE / 2 ),
		} );
		const x = Math.max( display.workArea.x - MINI_SIZE + 24,
			Math.min( display.workArea.x + display.workArea.width - 24, requestedX ) );
		const y = Math.max( display.workArea.y - MINI_SIZE + 24,
			Math.min( display.workArea.y + display.workArea.height - 24, requestedY ) );
		mainWindow.setPosition( Math.round( x ), Math.round( y ) );
		anchorX = Math.round( x );
		anchorY = Math.round( y );
		return;

	}
	if ( phase === 'end' ) {

		windowMoveState = null;
		void saveWindowState();

	}

} );
ipcMain.on( 'tidewater-bilibili:tv-fullscreen', ( _event, active ) => {

	const next = Boolean( active );
	if ( next === bilibiliTvFullscreen ) return;
	bilibiliTvFullscreen = next;
	applyWindowState( { ...displayState, fullscreen: next }, { restoringFullscreen: ! next } );
	void adapterHost?.dispatchFullscreen( next ).then( () => {

		rebuildTrayMenu();

	} ).catch( error => console.warn( `Anchor TV adapter dispatch failed: ${ error.message }` ) );

} );

if ( ! hasSingleInstanceLock ) {

	app.quit();

} else {

	app.on( 'second-instance', showMainWindow );
	app.on( 'will-quit', () => {

		globalShortcut.unregisterAll();
		inputLockShortcutRegistered = false;

	} );
	app.on( 'before-quit', event => {

		if ( isQuitting ) return;
		event.preventDefault();
		void quitAnchorTv();

	} );
	app.on( 'window-all-closed', () => {

		if ( isQuitting ) return;

	} );

	app.whenReady().then( async () => {

		app.setAppUserModelId( 'com.anchor.tv' );
		configureBilibiliSession();
		configureLocalSession();
		await mkdir( app.getPath( 'userData' ), { recursive: true } );
		const savedWindowPosition = await windowState.load();
		if ( savedWindowPosition ) {

			const position = clampMiniPosition( savedWindowPosition );
			anchorX = position.x;
			anchorY = position.y;
			customWidth = Number.isSafeInteger( savedWindowPosition.width )
				? savedWindowPosition.width : null;

		}
		adapterHost = new AnchorTvAdapterHost( {
			adapterRoot,
			settingsFile: join( app.getPath( 'userData' ), 'anchor-tv-adapters.json' ),
		} );
		await adapterHost.load();
		snapshotSessionId = randomUUID();
		snapshotServer = new AnchorTvSnapshotServer( {
			port: TV_API_PORT,
			sessionId: snapshotSessionId,
			controlToken: mediaControlToken,
			onCommand: executeAnchorTvMediaCommand,
		} );
		try {

			await snapshotServer.start();

		} catch ( error ) {

			await snapshotServer?.close().catch( () => {} );
			snapshotServer = null;
			snapshotSessionId = '';
			if ( smokeTest ) throw error;
			console.warn( `Anchor TV snapshot API unavailable: ${ error.message }` );

		}
		if ( snapshotServer ) {

			try {

				await publishControlDiscovery();

			} catch ( error ) {

				console.warn( `Anchor TV control discovery unavailable: ${ error.message }` );

			}

		}
		const rendererUrl = await ensureRenderer();
		createMainWindow( rendererUrl );
		createTray();
		registerInputLockShortcut();
		if ( createShortcutRequested ) {

			const shortcut = createDesktopShortcut(
				process.env.ANCHOR_TV_SHORTCUT_PATH?.trim() || undefined,
			);
			if ( shortcut ) console.log( `Desktop shortcut: ${ shortcut }` );
			else console.warn( 'Anchor TV desktop shortcut was not created' );

		}

	} ).catch( error => {

		console.error( 'Anchor TV startup failed', error );
		app.exit( 1 );

	} );

}
