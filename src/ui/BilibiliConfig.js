const BVID_RE = /BV[0-9A-Za-z]+/;
const object = value => value !== null && typeof value === 'object' && ! Array.isArray( value );
const string = value => value === undefined || value === null || typeof value === 'string';

export const EMPTY_BILIBILI_CONFIG = Object.freeze( { version: 1, defaultVideo: '', sources: [] } );

// JSON is the only video catalog source. This module validates its shape and contains no video data.
export function normalizeBilibiliConfig( value ) {

	if ( ! object( value ) || ! Array.isArray( value.sources ) || value.sources.length > 500 ) return null;
	if ( ! string( value.defaultVideo ) ) return null;
	const sources = [];
	for ( const raw of value.sources ) {

		if ( ! object( raw ) || ! string( raw.id ) || ! string( raw.title ) || ! string( raw.url ) || ! string( raw.bvid )
			|| raw.parts !== undefined && ! Array.isArray( raw.parts )
			|| raw.items !== undefined && ! Array.isArray( raw.items ) ) return null;
		if ( ! raw.url && ! raw.bvid && ! raw.title ) return null;
		const source = {
			...raw,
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
				|| ! string( item.bvid ) || ! string( item.url ) || ! string( item.title ) ) ) ) return null;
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

	} ) || { id: 'custom', url: value };

}

export function bilibiliDefaultSource( config = EMPTY_BILIBILI_CONFIG ) {

	return findBilibiliVideoSource( config.defaultVideo, config.sources );

}
