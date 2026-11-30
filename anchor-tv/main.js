import { BilibiliWindow, bilibiliVideoPlaylist } from '../src/ui/BilibiliWindow.js';
import { bilibiliDefaultSource, EMPTY_BILIBILI_CONFIG } from '../src/ui/BilibiliConfig.js';
import { loadBilibiliConfig, subscribeBilibiliConfig } from '../src/ui/BilibiliConfigClient.js';
import { icon } from '../src/ui/icons.js';

const host = document.getElementById( 'anchor-tv-root' );
let config = EMPTY_BILIBILI_CONFIG;
let configUnsubscribe = null;
let adapterState = [];

try {

	config = await loadBilibiliConfig();

} catch ( error ) {

	console.warn( 'Anchor TV video catalog unavailable', error );

}

const tv = new BilibiliWindow( host, {
	config,
	source: bilibiliDefaultSource( config ),
} );
window.__anchorTv = tv;

const transport = window.anchorTv;
const tvBody = tv.el.querySelector( '.gm-bili-tv' );
const picker = buildPicker();
const settings = buildSettings();
const dragRegion = buildDragRegion();
const resizeHandles = buildResizeHandles();
tv.onInteract = event => {

	const target = event?.target;
	if ( target?.closest?.( '.anchor-tv-picker-button, .anchor-tv-video-list, .anchor-tv-settings-button, .anchor-tv-settings' ) ) return;
	picker.setOpen( false );
	settings.setOpen( false );

};
const unsubscribeAdapterChanges = transport?.onPauseAdaptersChanged?.( next => {

	adapterState = next;
	renderAdapterSettings();

} );
tvBody.append( picker.menu, dragRegion, ...resizeHandles, settings.button, settings.panel );
tv.el.classList.add( 'anchor-tv-window' );

tv.onDisplayStateChange = state => {

	transport?.setDisplayState?.( state );
	if ( state.hidden ) return;
	if ( ! state.mini ) publishSnapshot();

};
tv.onVideoTitleChange = () => publishSnapshot();
tv.onItemChange = () => {

	syncPicker();
	publishSnapshot();

};

await tv.start( { mini: true } );
installMiniLogoDragging();
rebuildPicker();
void refreshAdapters();
configUnsubscribe = subscribeBilibiliConfig( next => {

	config = next;
	tv.applyVideoCatalog( next );
	rebuildPicker();
	publishSnapshot();

}, error => console.warn( 'Anchor TV config update ignored', error ) );

const snapshotTimer = setInterval( publishSnapshot, 1000 );
window.addEventListener( 'pagehide', () => {

	configUnsubscribe?.();
	unsubscribeAdapterChanges?.();
	clearInterval( snapshotTimer );
	tv.dispose();

} );

function buildPicker() {

	const button = document.createElement( 'button' );
	button.type = 'button';
	button.className = 'anchor-tv-picker-button gm-bili-icon-button';
	button.setAttribute( 'aria-label', '打开视频列表' );
	button.setAttribute( 'aria-haspopup', 'menu' );
	button.setAttribute( 'aria-expanded', 'false' );
	button.innerHTML = icon( 'menu' );
	const menu = document.createElement( 'div' );
	menu.className = 'anchor-tv-video-list';
	menu.setAttribute( 'role', 'menu' );
	menu.setAttribute( 'aria-label', '视频列表' );
	menu.hidden = true;
	const actions = tv.el.querySelector( '.gm-bili-actions' );
	const fullscreen = tv.el.querySelector( '.is-fullscreen' );
	if ( ! actions || ! fullscreen ) throw new Error( 'Anchor TV player actions are unavailable' );
	actions.insertBefore( button, fullscreen.nextSibling );
	button.addEventListener( 'click', event => {

		event.stopPropagation();
		setPickerOpen( menu.hidden );

	} );
	button.addEventListener( 'pointerdown', event => event.stopPropagation() );
	menu.addEventListener( 'pointerdown', event => event.stopPropagation() );
	menu.addEventListener( 'wheel', event => event.stopPropagation(), { passive: true } );
	return {
		button, menu,
		setOpen( open ) {

			menu.hidden = ! open;
			button.setAttribute( 'aria-expanded', String( open ) );
			button.classList.toggle( 'is-open', open );
			if ( open ) {

				settings.setOpen( false );
				syncPicker();
				menu.querySelector( '.is-current' )?.focus( { preventScroll: true } );

			}

		},
	};

}

function buildSettings() {

	const button = document.createElement( 'button' );
	button.type = 'button';
	button.className = 'anchor-tv-settings-button';
	button.setAttribute( 'aria-label', '小电视设置' );
	button.setAttribute( 'aria-haspopup', 'dialog' );
	button.setAttribute( 'aria-expanded', 'false' );
	button.innerHTML = icon( 'sliders' );
	button.hidden = ! transport?.listPauseAdapters;
	const panel = document.createElement( 'div' );
	panel.className = 'anchor-tv-settings';
	panel.setAttribute( 'role', 'dialog' );
	panel.setAttribute( 'aria-label', '兼容游戏暂停设置' );
	panel.hidden = true;
	const setOpen = open => {

		panel.hidden = ! open;
		button.setAttribute( 'aria-expanded', String( open ) );
		if ( open ) {

			picker.setOpen( false );
			void refreshAdapters();

		}

	};
	button.addEventListener( 'click', event => {

		event.stopPropagation();
		setOpen( panel.hidden );

	} );
	button.addEventListener( 'pointerdown', event => event.stopPropagation() );
	panel.addEventListener( 'pointerdown', event => event.stopPropagation() );

	return {
		button, panel,
		setOpen,
	};

}

function buildDragRegion() {

	const region = document.createElement( 'div' );
	region.className = 'anchor-tv-drag-region';
	region.setAttribute( 'aria-hidden', 'true' );
	return region;

}

function buildResizeHandles() {

	return [ 'left', 'right' ].map( side => {

		const handle = document.createElement( 'div' );
		handle.className = `anchor-tv-resize-handle is-${ side }`;
		handle.setAttribute( 'role', 'separator' );
		handle.setAttribute( 'aria-label', side === 'left' ? '从左侧调整电视宽度' : '从右侧调整电视宽度' );
		handle.setAttribute( 'aria-orientation', 'vertical' );
		let pointerId = null;
		const finish = event => {

			if ( pointerId === null || event.pointerId !== pointerId ) return;
			pointerId = null;
			transport?.endWindowResize?.();
			if ( handle.hasPointerCapture?.( event.pointerId ) ) handle.releasePointerCapture( event.pointerId );

		};
		handle.addEventListener( 'pointerdown', event => {

			if ( event.button !== 0 ) return;
			event.preventDefault();
			event.stopPropagation();
			pointerId = event.pointerId;
			handle.setPointerCapture?.( event.pointerId );
			transport?.beginWindowResize?.( side, event.screenX );

		} );
		handle.addEventListener( 'pointermove', event => {

			if ( pointerId === null || event.pointerId !== pointerId ) return;
			event.preventDefault();
			transport?.updateWindowResize?.( event.screenX );

		} );
		handle.addEventListener( 'pointerup', finish );
		handle.addEventListener( 'pointercancel', finish );
		return handle;

	} );

}

function installMiniLogoDragging() {

	let pointerId = null;
	let startX = 0;
	let startY = 0;
	let dragged = false;
	let suppressClick = false;
	tv.el.addEventListener( 'click', event => {

		if ( ! suppressClick ) return;
		suppressClick = false;
		event.preventDefault();
		event.stopImmediatePropagation();

	}, true );
	tv.el.addEventListener( 'pointerdown', event => {

		if ( event.button !== 0 || ! tv.el.classList.contains( 'is-mini' ) ) return;
		pointerId = event.pointerId;
		startX = event.screenX;
		startY = event.screenY;
		dragged = false;
		tv.el.setPointerCapture?.( event.pointerId );
		tv.el.classList.add( 'is-logo-dragging' );
		transport?.beginWindowMove?.( startX, startY );

	} );
	tv.el.addEventListener( 'pointermove', event => {

		if ( pointerId === null || event.pointerId !== pointerId ) return;
		if ( ! dragged && Math.hypot( event.screenX - startX, event.screenY - startY ) >= 3 ) dragged = true;
		if ( ! dragged ) return;
		event.preventDefault();
		transport?.updateWindowMove?.( event.screenX, event.screenY );

	} );
	const finish = event => {

		if ( pointerId === null || event.pointerId !== pointerId ) return;
		pointerId = null;
		transport?.endWindowMove?.();
		tv.el.classList.remove( 'is-logo-dragging' );
		if ( tv.el.hasPointerCapture?.( event.pointerId ) ) tv.el.releasePointerCapture( event.pointerId );
		if ( dragged ) {

			suppressClick = true;
			setTimeout( () => {

				suppressClick = false;

			}, 50 );

		}
		dragged = false;

	};
	tv.el.addEventListener( 'pointerup', finish );
	tv.el.addEventListener( 'pointercancel', finish );

}

function setPickerOpen( open ) {

	picker.setOpen( open );

}

function rebuildPicker() {

	const entries = bilibiliVideoPlaylist( config.sources );
	const items = entries.map( ( entry, index ) => {

		const button = document.createElement( 'button' );
		button.type = 'button';
		button.className = 'anchor-tv-video-list-item';
		button.setAttribute( 'role', 'menuitem' );
		const number = document.createElement( 'span' );
		number.className = 'anchor-tv-video-list-index';
		number.textContent = String( index + 1 ).padStart( 2, '0' );
		const title = document.createElement( 'span' );
		title.className = 'anchor-tv-video-list-title';
		title.textContent = entry.title;
		button.append( number, title );
		button.source = entry.source;
		button.itemIndex = entry.itemIndex;
		button.sourceKey = entry.sourceKey;
		button.addEventListener( 'click', event => {

			event.stopPropagation();
			picker.setOpen( false );
			tv.selectSource( entry.source, { itemIndex: entry.itemIndex } );

		} );
		return button;

	} );
	picker.menu.replaceChildren( ...items );
	syncPicker();

}

function syncPicker() {

	const sourceKey = tv.source?.id || tv.source?.bvid || tv.source?.url;
	for ( const item of picker.menu.querySelectorAll( '.anchor-tv-video-list-item' ) ) {

		const active = item.sourceKey === sourceKey && item.itemIndex === tv.itemIndex;
		item.classList.toggle( 'is-current', active );
		if ( active ) item.setAttribute( 'aria-current', 'true' );
		else item.removeAttribute( 'aria-current' );

	}

}

async function refreshAdapters() {

	if ( ! transport?.listPauseAdapters ) return;
	try {

		adapterState = await transport.listPauseAdapters();
		if ( ! Array.isArray( adapterState ) ) adapterState = [];

	} catch {

		adapterState = [];

	}
	renderAdapterSettings();

}

function renderAdapterSettings() {

	const heading = document.createElement( 'h2' );
	heading.textContent = '兼容游戏暂停';
	const note = document.createElement( 'p' );
	note.className = 'anchor-tv-settings-note';
	note.textContent = '小电视进入全屏时发送通用事件；这里只启用已安装的适配器。';
	const rows = adapterState.map( adapter => {

		const row = document.createElement( 'label' );
		row.className = 'anchor-tv-adapter-row';
		const label = document.createElement( 'span' );
		label.className = 'anchor-tv-adapter-name';
		label.textContent = adapter.displayName || adapter.id;
		const status = document.createElement( 'span' );
		status.className = 'anchor-tv-adapter-status';
		status.textContent = adapter.status || '已安装';
		label.append( status );
		const input = document.createElement( 'input' );
		input.type = 'checkbox';
		input.checked = Boolean( adapter.enabled );
		input.addEventListener( 'change', async () => {

			input.disabled = true;
			try {

				const next = await transport?.setPauseAdapterEnabled?.( adapter.id, input.checked );
				if ( Array.isArray( next ) ) adapterState = next;
				renderAdapterSettings();

			} finally {

				input.disabled = false;

			}

		} );
		row.append( label, input );
		return row;

	} );
	settings.panel.replaceChildren( heading, note, ...rows );

}

function publishSnapshot() {

	if ( ! transport?.publishSnapshot ) return;
	const display = tv.displayState;
	const video = display.mini || display.hidden ? null : tv.currentVideoContext();
	const playback = tv.playbackState;
	transport.publishSnapshot( {
		visible: ! display.hidden && ! display.mini,
		mini: display.mini,
		fullscreen: display.fullscreen,
		playing: Boolean( video && ! playback.paused && ! playback.ended ),
		video,
	} );

}

document.addEventListener( 'pointerdown', event => {

	if ( ! picker.button.contains( event.target ) && ! picker.menu.contains( event.target ) ) picker.setOpen( false );
	if ( ! settings.button.contains( event.target ) && ! settings.panel.contains( event.target ) ) settings.setOpen( false );

}, true );
