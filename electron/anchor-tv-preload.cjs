const { contextBridge, ipcRenderer } = require( 'electron' );

contextBridge.exposeInMainWorld( 'tidewaterElectron', Object.freeze( {
	isElectron: true,
	platform: process.platform,
	getBilibiliLoginStatus: () => ipcRenderer.invoke( 'tidewater-bilibili:login-status' ),
	openBilibiliLogin: () => ipcRenderer.invoke( 'tidewater-bilibili:open-login' ),
	setBilibiliQuality: ( qn ) => ipcRenderer.invoke( 'tidewater-bilibili:set-quality', qn ),
	getYouTubeQualityState: () => ipcRenderer.invoke( 'anchor-tv:youtube-quality-state' ),
	setYouTubeQuality: ( level ) => ipcRenderer.invoke( 'anchor-tv:youtube-set-quality', String( level || '' ) ),
	disableBilibiliDanmaku: () => ipcRenderer.invoke( 'tidewater-bilibili:disable-danmaku' ),
	setBilibiliMuted: ( muted ) => ipcRenderer.invoke( 'tidewater-bilibili:set-muted', muted ),
	setBilibiliVolume: ( volume ) => ipcRenderer.invoke( 'tidewater-bilibili:set-volume', volume ),
	setBilibiliTvFullscreen: ( active ) => ipcRenderer.send( 'tidewater-bilibili:tv-fullscreen', Boolean( active ) ),
	onBilibiliInvalidVideo: ( callback ) => {

		if ( typeof callback !== 'function' ) return () => {};
		const handler = ( _event, payload ) => callback( {
			url: typeof payload?.url === 'string' ? payload.url.slice( 0, 2048 ) : '',
		} );
		ipcRenderer.on( 'tidewater-bilibili:invalid-video', handler );
		return () => ipcRenderer.removeListener( 'tidewater-bilibili:invalid-video', handler );

	},
} ) );

contextBridge.exposeInMainWorld( 'anchorTv', Object.freeze( {
	setDisplayState: ( state ) => ipcRenderer.send( 'anchor-tv:display-state', state ),
	publishSnapshot: ( snapshot ) => ipcRenderer.send( 'anchor-tv:snapshot', snapshot ),
	getInputLocked: () => ipcRenderer.invoke( 'anchor-tv:get-input-lock' ),
	lockInput: () => ipcRenderer.invoke( 'anchor-tv:lock-input' ),
	beginWindowResize: ( side, screenX ) => ipcRenderer.send( 'anchor-tv:window-resize', {
		phase: 'start',
		side,
		screenX: Number( screenX ),
	} ),
	updateWindowResize: ( screenX ) => ipcRenderer.send( 'anchor-tv:window-resize', {
		phase: 'move',
		screenX: Number( screenX ),
	} ),
	endWindowResize: () => ipcRenderer.send( 'anchor-tv:window-resize', { phase: 'end' } ),
	beginWindowMove: ( screenX, screenY ) => ipcRenderer.send( 'anchor-tv:window-move', {
		phase: 'start',
		screenX: Number( screenX ),
		screenY: Number( screenY ),
	} ),
	updateWindowMove: ( screenX, screenY ) => ipcRenderer.send( 'anchor-tv:window-move', {
		phase: 'move',
		screenX: Number( screenX ),
		screenY: Number( screenY ),
	} ),
	endWindowMove: () => ipcRenderer.send( 'anchor-tv:window-move', { phase: 'end' } ),
	onInputLockChanged: ( callback ) => {

		if ( typeof callback !== 'function' ) return () => {};
		const handler = ( _event, locked ) => callback( locked === true );
		ipcRenderer.on( 'anchor-tv:input-lock-changed', handler );
		return () => ipcRenderer.removeListener( 'anchor-tv:input-lock-changed', handler );

	},
} ) );
