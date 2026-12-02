const BVID_RE = /BV[0-9A-Za-z]+/;
const YOUTUBE_VIDEO_ID_RE = /^[0-9A-Za-z_-]{11}$/;
const YOUTUBE_PLAYLIST_ID_RE = /^[0-9A-Za-z_-]{12,128}$/;
const VIDEO_PLATFORMS = new Set( [ 'bilibili', 'youtube' ] );
const object = value => value !== null && typeof value === 'object' && ! Array.isArray( value );
const string = value => value === undefined || value === null || typeof value === 'string';

export const EMPTY_BILIBILI_CONFIG = Object.freeze( { version: 1, defaultVideo: '', sources: [] } );

export function normalizeVideoPlatform( value ) {

	const platform = String( value ?? 'bilibili' ).trim().toLowerCase();
	return VIDEO_PLATFORMS.has( platform ) ? platform : null;

}

export function youtubePlaylistId( value ) {

	if ( typeof value !== 'string' || ! value.trim() ) return null;
	const raw = value.trim();
	if ( YOUTUBE_PLAYLIST_ID_RE.test( raw ) ) return raw;
	try {

		const url = new URL( raw );
		const playlistId = url.searchParams.get( 'list' ) || '';
		return YOUTUBE_PLAYLIST_ID_RE.test( playlistId ) ? playlistId : null;

	} catch {

		return null;

	}

}

export function youtubeVideoId( value ) {

	if ( typeof value !== 'string' || ! value.trim() ) return null;
	const raw = value.trim();
	if ( YOUTUBE_VIDEO_ID_RE.test( raw ) ) return raw;
	let url;
	try {

		url = new URL( raw );

	} catch {

		return null;

	}
	const host = url.hostname.toLowerCase().replace( /^www\./, '' );
	if ( host === 'youtu.be' ) {

		const videoId = url.pathname.split( '/' ).filter( Boolean )[ 0 ] || '';
		return YOUTUBE_VIDEO_ID_RE.test( videoId ) ? videoId : null;

	}
	if ( host !== 'youtube.com' && host !== 'youtube-nocookie.com' && host !== 'm.youtube.com' && host !== 'music.youtube.com' ) {

		return null;

	}
	const queryVideoId = url.searchParams.get( 'v' ) || '';
	if ( YOUTUBE_VIDEO_ID_RE.test( queryVideoId ) ) return queryVideoId;
	const pathVideoId = url.pathname.match( /^\/(?:embed|shorts|live)\/([0-9A-Za-z_-]{11})(?:\/|$)/ )?.[ 1 ] || '';
	return YOUTUBE_VIDEO_ID_RE.test( pathVideoId ) ? pathVideoId : null;

}

// JSON is the only video catalog source. This module validates its shape and contains no video data.
export function normalizeBilibiliConfig( value ) {

	if ( ! object( value ) || ! Array.isArray( value.sources ) || value.sources.length > 500 ) return null;
	if ( ! string( value.defaultVideo ) ) return null;
	const sources = [];
	for ( const raw of value.sources ) {

		if ( ! object( raw ) || ! string( raw.id ) || ! string( raw.title ) || ! string( raw.url ) || ! string( raw.bvid )
			|| raw.platform !== undefined && typeof raw.platform !== 'string'
			|| raw.videoId !== undefined && ! string( raw.videoId )
			|| raw.playlistId !== undefined && ! string( raw.playlistId )
			|| raw.display !== undefined && typeof raw.display !== 'boolean'
			|| raw.parts !== undefined && ! Array.isArray( raw.parts )
			|| raw.items !== undefined && ! Array.isArray( raw.items ) ) return null;
		if ( ! raw.url && ! raw.bvid && ! raw.title ) return null;
		const platform = normalizeVideoPlatform( raw.platform );
		if ( ! platform ) return null;
		const source = {
			...raw,
			platform,
			id: raw.id ?? '',
			title: raw.title ?? '',
			url: raw.url ?? '',
			bvid: raw.bvid ?? '',
			parts: raw.parts?.map( part => ( object( part ) ? { ...part } : part ) ),
			items: raw.items?.map( item => ( object( item ) ? { ...item } : item ) ),
		};
		if ( source.items?.some( item => ! object( item ) && typeof item !== 'string' ) ) return null;
		if ( source.items?.some( item => object( item )
			&& ( item.page !== undefined && ! Number.isSafeInteger( Number( item.page ) )
				|| ! string( item.bvid ) || ! string( item.url ) || ! string( item.title )
				|| item.videoId !== undefined && ! string( item.videoId )
				|| item.playlistId !== undefined && ! string( item.playlistId ) ) ) ) return null;
		if ( source.parts?.some( part => object( part )
			&& part.display !== undefined && typeof part.display !== 'boolean' ) ) return null;
		if ( source.items?.some( item => object( item )
			&& item.display !== undefined && typeof item.display !== 'boolean' ) ) return null;
		if ( platform === 'youtube' && source.items?.some( item => {

			if ( ! object( item ) ) return true;
			const videoId = youtubeVideoId( item.videoId || item.url || '' );
			return item.videoId !== undefined && ! videoId;

		} ) ) return null;
		if ( platform === 'youtube' ) {

			const hasPlaylist = Boolean( youtubePlaylistId( source.playlistId || source.url || '' ) );
			const hasVideo = Boolean( youtubeVideoId( source.videoId || source.url || '' ) );
			const hasItemVideo = source.items?.some( item => object( item )
				&& Boolean( youtubeVideoId( item.videoId || item.url || '' ) ) ) || false;
			if ( ! hasPlaylist && ! hasVideo && ! hasItemVideo ) return null;

		}
		sources.push( source );

	}
	return { version: 1, defaultVideo: value.defaultVideo ?? '', sources };

}

export function bilibiliSortValue( value, fallback ) {

	const selected = value === undefined || value === null || value === '' ? fallback : value;
	if ( selected === undefined || selected === null || selected === '' ) return Number.POSITIVE_INFINITY;
	if ( typeof selected === 'string' && selected.trim() === '' ) return Number.POSITIVE_INFINITY;
	const number = Number( selected );
	return Number.isFinite( number ) ? number : Number.POSITIVE_INFINITY;

}

export function stableBilibiliSort( entries, getSort ) {

	return entries
		.map( ( entry, index ) => ( { entry, index, sort: getSort( entry ) } ) )
		.sort( ( a, b ) => a.sort - b.sort || a.index - b.index )
		.map( record => record.entry );

}

export function findBilibiliVideoSource( selector, sources = [] ) {

	if ( ! Array.isArray( sources ) || sources.length === 0 ) return null;
	if ( selector === undefined || selector === null || selector === '' ) return sources[ 0 ];
	const value = String( selector ).trim();
	if ( /^\d+$/.test( value ) ) return sources[ Number( value ) ] || sources[ 0 ];
	const requestedBvid = value.match( BVID_RE )?.[ 0 ];
	return sources.find( source => {

		if ( source.id === value || source.url === value || source.bvid === value ) return true;
		const sourceBvid = source.bvid || source.url?.match?.( BVID_RE )?.[ 0 ];
		return Boolean( requestedBvid && sourceBvid === requestedBvid );

	} ) || {
		id: 'custom',
		url: value,
		platform: youtubePlaylistId( value ) || youtubeVideoId( value ) ? 'youtube' : 'bilibili',
	};

}

export function bilibiliDefaultSource( config = EMPTY_BILIBILI_CONFIG ) {

	return findBilibiliVideoSource( config.defaultVideo, config.sources );

}
