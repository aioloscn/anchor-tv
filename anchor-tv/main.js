import {
	BilibiliWindow,
	bilibiliVideoPlaylist,
	groupBilibiliVideoPlaylist,
	videoSourceKey,
} from '../src/ui/BilibiliWindow.js';
import { bilibiliDefaultSource, EMPTY_BILIBILI_CONFIG } from '../src/ui/BilibiliConfig.js';
import { loadBilibiliConfig, subscribeBilibiliConfig } from '../src/ui/BilibiliConfigClient.js';
import { icon } from '../src/ui/icons.js';

const host = document.getElementById( 'anchor-tv-root' );
const PLAYBACK_STATE_KEY = 'anchor-tv:last-playback:v1';
const smokeMode = new URLSearchParams( globalThis.location?.search || '' ).has( 'smoke-test' );
let config = EMPTY_BILIBILI_CONFIG;
let configUnsubscribe = null;
let inputLocked = false;
let pickerGroupId = 0;
const expandedPickerGroups = new Set();

try {

	config = await loadBilibiliConfig();

} catch ( error ) {

	console.warn( 'Anchor TV video catalog unavailable', error );

}

const restoredPlayback = smokeMode ? null : loadPlaybackState();
const restoredPlaybackEntry = findPlaybackEntry( restoredPlayback, config.sources );
const tv = new BilibiliWindow( host, {
	config,
	source: restoredPlaybackEntry?.source || bilibiliDefaultSource( config ),
} );
if ( restoredPlaybackEntry ) {

	tv.restorePlaybackPosition( restoredPlaybackEntry.itemIndex, restoredPlayback.positionSeconds );

}
window.__anchorTv = tv;
window.__anchorTvFlushPlayback = () => savePlaybackState( { force: true } );

const transport = window.anchorTv;
const tvBody = tv.el.querySelector( '.gm-bili-tv' );
const picker = buildPicker();
const contextMenu = buildInputLockMenu();
const dragRegion = buildDragRegion();
const resizeHandles = buildResizeHandles();
tv.onInteract = event => {

	const target = event?.target;
	if ( target?.closest?.( '.anchor-tv-picker-button, .anchor-tv-video-list, .anchor-tv-context-menu' ) ) return;
	picker.setOpen( false );
	contextMenu.setOpen( false );

};
tv.onContextMenuRequest = request => openInputLockMenu( request.x, request.y );
tvBody.append( picker.menu, contextMenu.menu, ...resizeHandles );
tv.el.append( dragRegion );
tv.el.classList.add( 'anchor-tv-window' );
const unsubscribeInputLock = transport?.onInputLockChanged?.( applyInputLockState );
const initialInputLock = transport?.getInputLocked?.();
initialInputLock?.then( applyInputLockState ).catch( error =>
	console.warn( 'Anchor TV input lock state unavailable', error ) );

tv.onDisplayStateChange = state => {

	transport?.setDisplayState?.( state );
	if ( state.mini ) savePlaybackState( { force: true } );
	if ( state.hidden ) return;
	if ( ! state.mini ) publishSnapshot();

};
tv.onVideoTitleChange = () => publishSnapshot();
tv.onItemChange = () => {

	syncPicker();
	savePlaybackState( { force: true } );
	publishSnapshot();

};
tv.onPlaylistChange = () => {

	rebuildPicker();
	publishSnapshot();

};

await tv.start( { mini: true } );
installMiniLogoDragging();
rebuildPicker();
configUnsubscribe = subscribeBilibiliConfig( next => {

	config = next;
	tv.applyVideoCatalog( next );
	rebuildPicker();
	publishSnapshot();

}, error => console.warn( 'Anchor TV config update ignored', error ) );

let lastSavedPlaybackState = '';

function loadPlaybackState() {

	try {

		const value = JSON.parse( globalThis.localStorage?.getItem( PLAYBACK_STATE_KEY ) || 'null' );
		if ( ! value || typeof value !== 'object' || value.version !== 1 ) return null;
		if ( typeof value.sourceKey !== 'string' || ! value.sourceKey ) return null;
		if ( value.platform !== 'bilibili' && value.platform !== 'local' ) return null;
		if ( value.platform === 'local' && typeof value.localPath !== 'string' ) return null;
		const positionSeconds = Number( value.positionSeconds );
		if ( ! Number.isFinite( positionSeconds ) || positionSeconds < 0 ) return null;
		return {
			...value,
			positionSeconds,
			itemIndex: Number.isSafeInteger( Number( value.itemIndex ) ) ? Number( value.itemIndex ) : null,
		};

	} catch {

		return null;

	}

}

function findPlaybackEntry( state, sources ) {

	if ( ! state ) return null;
	const entries = bilibiliVideoPlaylist( sources );
	const sourceEntries = entries.filter( ( entry ) => entry.sourceKey === state.sourceKey && entry.platform === state.platform );
	const exact = sourceEntries.find( ( entry ) => state.platform === 'local'
		? Boolean( state.localPath && entry.localPath === state.localPath )
		: Boolean( state.bvid && entry.bvid === state.bvid && entry.page === Number( state.page ) ) );
	if ( exact ) return exact;
	if ( state.itemIndex !== null ) return sourceEntries.find( ( entry ) => entry.itemIndex === state.itemIndex ) || null;
	return null;

}

function savePlaybackState( { force = false } = {} ) {

	if ( smokeMode ) return false;
	try {

		const state = tv.playbackPersistenceState();
		if ( ! state ) return false;
		const serialized = JSON.stringify( state );
		if ( ! force && serialized === lastSavedPlaybackState ) return false;
		globalThis.localStorage?.setItem( PLAYBACK_STATE_KEY, serialized );
		lastSavedPlaybackState = serialized;
		return true;

	} catch ( error ) {

		console.debug( 'Anchor TV playback state could not be saved', error );
		return false;

	}

}

const snapshotTimer = setInterval( publishSnapshot, 1000 );
window.addEventListener( 'pagehide', () => {

	savePlaybackState( { force: true } );
	configUnsubscribe?.();
	unsubscribeInputLock?.();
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

			const nextOpen = Boolean( open && ! inputLocked );
			menu.hidden = ! nextOpen;
			button.setAttribute( 'aria-expanded', String( nextOpen ) );
			button.classList.toggle( 'is-open', nextOpen );
			if ( nextOpen ) {

				syncPicker();
				( menu.querySelector( '.anchor-tv-video-list-children:not([hidden]) .anchor-tv-video-list-item.is-current' )
					|| menu.querySelector( '.anchor-tv-video-list-group-button.is-current' ) )
					?.focus( { preventScroll: true } );

			}

		},
	};

}

function buildInputLockMenu() {

	const menu = document.createElement( 'div' );
	menu.className = 'anchor-tv-context-menu';
	menu.setAttribute( 'role', 'menu' );
	menu.setAttribute( 'aria-label', '小电视右键菜单' );
	menu.hidden = true;
	const lock = document.createElement( 'button' );
	lock.type = 'button';
	lock.className = 'anchor-tv-context-menu-item';
	lock.setAttribute( 'role', 'menuitem' );
	lock.textContent = '锁定鼠标穿透';
	lock.addEventListener( 'pointerdown', event => event.stopPropagation() );
	lock.addEventListener( 'click', event => {

		event.stopPropagation();
		menu.hidden = true;
		void transport?.lockInput?.();

	} );
	menu.append( lock );
	return {
		menu,
		lock,
		setOpen( open ) {

			const nextOpen = Boolean( open && ! inputLocked );
			menu.hidden = ! nextOpen;
			if ( nextOpen ) lock.focus( { preventScroll: true } );

		},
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

		if ( suppressClick ) {

			suppressClick = false;
			event.preventDefault();
			event.stopImmediatePropagation();
			return;

		}
		if ( ! tv.el.classList.contains( 'is-mini' ) ) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		openMiniVideoList();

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

function openMiniVideoList() {

	if ( ! tv.expandFromMini( { load: true, autoplay: false } ) ) return;
	picker.setOpen( false );

}

function applyInputLockState( locked ) {

	inputLocked = locked === true;
	tv.el.classList.toggle( 'is-input-locked', inputLocked );
	if ( ! inputLocked ) return;
	picker.setOpen( false );
	contextMenu.setOpen( false );
	document.activeElement?.blur?.();

}

function rebuildPicker() {

	const entries = bilibiliVideoPlaylist( config.sources );
	const groups = groupBilibiliVideoPlaylist( entries );
	const availableKeys = new Set( groups.filter( group => group.collection ).map( group => group.sourceKey ) );
	for ( const sourceKey of expandedPickerGroups ) {

		if ( ! availableKeys.has( sourceKey ) ) expandedPickerGroups.delete( sourceKey );

	}
	const items = groups.map( createPickerGroup );
	picker.menu.replaceChildren( ...items );
	syncPicker();

}

function createPlayablePickerButton( entry, index, { child = false } = {} ) {

	const button = document.createElement( 'button' );
	button.type = 'button';
	button.className = child
		? 'anchor-tv-video-list-item is-child'
		: 'anchor-tv-video-list-item';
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

}

function createPickerGroup( group, index ) {

	if ( ! group.collection ) return createPlayablePickerButton( group.entries[ 0 ], index );
	const wrapper = document.createElement( 'div' );
	wrapper.className = 'anchor-tv-video-list-group';
	wrapper.sourceKey = group.sourceKey;
	const panelId = `anchor-tv-video-group-${ ++ pickerGroupId }`;
	const button = document.createElement( 'button' );
	button.type = 'button';
	button.className = 'anchor-tv-video-list-group-button';
	button.setAttribute( 'role', 'menuitem' );
	button.setAttribute( 'aria-expanded', 'false' );
	button.setAttribute( 'aria-controls', panelId );
	button.setAttribute( 'aria-label', `${ group.title }，${ group.entries.length } 个视频` );
	button.sourceKey = group.sourceKey;
	const number = document.createElement( 'span' );
	number.className = 'anchor-tv-video-list-index';
	number.textContent = String( index + 1 ).padStart( 2, '0' );
	const title = document.createElement( 'span' );
	title.className = 'anchor-tv-video-list-title';
	title.textContent = group.title;
	const count = document.createElement( 'span' );
	count.className = 'anchor-tv-video-list-count';
	count.setAttribute( 'aria-hidden', 'true' );
	count.textContent = String( group.entries.length );
	const chevron = document.createElement( 'span' );
	chevron.className = 'anchor-tv-video-list-chevron';
	chevron.setAttribute( 'aria-hidden', 'true' );
	const meta = document.createElement( 'span' );
	meta.className = 'anchor-tv-video-list-meta';
	meta.append( count, chevron );
	button.append( number, title, meta );
	const panel = document.createElement( 'div' );
	panel.id = panelId;
	panel.className = 'anchor-tv-video-list-children';
	panel.setAttribute( 'role', 'group' );
	panel.setAttribute( 'aria-label', group.title );
	panel.replaceChildren( ...group.entries.map( ( entry, itemIndex ) =>
		createPlayablePickerButton( entry, itemIndex, { child: true } ) ) );
	const setExpanded = expanded => {

		button.setAttribute( 'aria-expanded', String( expanded ) );
		panel.hidden = ! expanded;
		wrapper.classList.toggle( 'is-expanded', expanded );
		if ( expanded ) expandedPickerGroups.add( group.sourceKey );
		else expandedPickerGroups.delete( group.sourceKey );

	};
	button.addEventListener( 'click', event => {

		event.stopPropagation();
		setExpanded( button.getAttribute( 'aria-expanded' ) !== 'true' );

	} );
	wrapper.append( button, panel );
	setExpanded( expandedPickerGroups.has( group.sourceKey ) );
	return wrapper;

}

function syncPicker() {

	const sourceKey = videoSourceKey( tv.source );
	for ( const item of picker.menu.querySelectorAll( '.anchor-tv-video-list-item' ) ) {

		const active = item.sourceKey === sourceKey && item.itemIndex === tv.itemIndex;
		item.classList.toggle( 'is-current', active );
		if ( active ) item.setAttribute( 'aria-current', 'true' );
		else item.removeAttribute( 'aria-current' );

	}
	for ( const group of picker.menu.querySelectorAll( '.anchor-tv-video-list-group' ) ) {

		const button = group.querySelector( '.anchor-tv-video-list-group-button' );
		const active = group.sourceKey === sourceKey
			&& Boolean( group.querySelector( '.anchor-tv-video-list-item.is-current' ) );
		button?.classList.toggle( 'is-current', active );

	}

}

function publishSnapshot() {

	savePlaybackState();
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
	if ( ! contextMenu.menu.contains( event.target ) ) contextMenu.setOpen( false );

}, true );

document.addEventListener( 'contextmenu', event => {

	if ( event.target?.closest?.( '.anchor-tv-context-menu' ) || ! tv.el.contains( event.target ) ) return;
	event.preventDefault();
	event.stopPropagation();
	openInputLockMenu( event.clientX, event.clientY );

}, true );

document.addEventListener( 'keydown', event => {

	if ( event.key !== 'Escape' || contextMenu.menu.hidden ) return;
	event.preventDefault();
	event.stopImmediatePropagation();
	contextMenu.setOpen( false );

}, true );

window.addEventListener( 'blur', () => contextMenu.setOpen( false ) );

function openInputLockMenu( clientX, clientY ) {

	if ( inputLocked || tv.displayState.mini || tv.el.hidden ) return;
	picker.setOpen( false );
	contextMenu.setOpen( true );
	const tvRect = tvBody.getBoundingClientRect();
	const menuRect = contextMenu.menu.getBoundingClientRect();
	const edge = 6;
	const requestedX = Number( clientX );
	const requestedY = Number( clientY );
	const left = Math.max( edge,
		Math.min( tvRect.width - menuRect.width - edge,
			( Number.isFinite( requestedX ) ? requestedX : tvRect.left + tvRect.width / 2 ) - tvRect.left ) );
	const top = Math.max( edge,
		Math.min( tvRect.height - menuRect.height - edge,
			( Number.isFinite( requestedY ) ? requestedY : tvRect.top + tvRect.height / 2 ) - tvRect.top ) );
	contextMenu.menu.style.left = `${ Math.round( left ) }px`;
	contextMenu.menu.style.top = `${ Math.round( top ) }px`;

}
