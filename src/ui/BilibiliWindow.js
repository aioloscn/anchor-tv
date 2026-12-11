import {
	bilibiliDefaultSource,
	bilibiliSortValue,
	configuredVolumePercent,
	EMPTY_BILIBILI_CONFIG,
	findBilibiliVideoSource,
	normalizeVideoPlatform,
	stableBilibiliSort,
} from './BilibiliConfig.js';

const FALLBACK_BVID = 'BV1EZM96kEoa';
const BVID_RE = /BV[0-9A-Za-z]+/;
const ELECTRON_EVENT_CHANNEL = 'tidewater-bilibili:event';
const ELECTRON_COMMAND_CHANNEL = 'tidewater-bilibili:command';
const VIDEO_TITLE_MAX_LENGTH = 120;
const COLLECTION_TITLE_MAX_LENGTH = 10;
const MAX_WIDTH_TIER = 4;
const MAX_KEYWORDS = 12;
const MAX_KEYWORD_LENGTH = 40;
const VOLUME_FEEDBACK_MS = 900;

const metadataCache = new Map();

export function effectiveVideoVolume( volume, volumePercent = 100, muted = false ) {

	if ( muted ) return 0;
	const uiVolume = Math.max( 0, Math.min( 1, Number( volume ) || 0 ) );
	return uiVolume * configuredVolumePercent( volumePercent, 100 ) / 100;

}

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

export function configuredKeywords( value ) {

	const parts = Array.isArray( value )
		? value
		: typeof value === 'string' ? value.split( /[,，;；\n]/ ) : [];
	const seen = new Set();
	const keywords = [];
	for ( const part of parts ) {

		const keyword = normalizeBilibiliVideoTitle( part ).slice( 0, MAX_KEYWORD_LENGTH );
		if ( ! keyword || seen.has( keyword ) ) continue;
		seen.add( keyword );
		keywords.push( keyword );
		if ( keywords.length >= MAX_KEYWORDS ) break;

	}
	return keywords;

}

function curtainPercent( value ) {

	const text = typeof value === 'number'
		? String( value )
		: typeof value === 'string' ? value.trim() : '';
	if ( ! text ) return 0;
	const percent = Number.parseFloat( text.replace( /%$/, '' ).trim() );
	if ( ! Number.isFinite( percent ) ) return 0;
	return Math.round( Math.max( 0, Math.min( 100, percent ) ) * 100 ) / 100;

}

function curtainCorner( value ) {

	if ( ! value || typeof value !== 'object' || Array.isArray( value ) ) return { width: 0, height: 0 };
	return {
		width: curtainPercent( value.width ),
		height: curtainPercent( value.height ),
	};

}

export function configuredCurtain( value, legacyTop, legacyBottom ) {

	if ( value !== undefined ) {

		if ( value && typeof value === 'object' && ! Array.isArray( value ) ) {

			return {
				top: curtainPercent( value.top ),
				bottom: curtainPercent( value.bottom ),
				topLeft: curtainCorner( value.topLeft ),
				topRight: curtainCorner( value.topRight ),
				bottomLeft: curtainCorner( value.bottomLeft ),
				bottomRight: curtainCorner( value.bottomRight ),
			};

		}
		return {
			top: typeof value === 'number' || typeof value === 'string' ? curtainPercent( value ) : 0,
			bottom: 0,
			topLeft: { width: 0, height: 0 },
			topRight: { width: 0, height: 0 },
			bottomLeft: { width: 0, height: 0 },
			bottomRight: { width: 0, height: 0 },
		};

	}
	return {
		top: curtainPercent( legacyTop ),
		bottom: curtainPercent( legacyBottom ),
		topLeft: { width: 0, height: 0 },
		topRight: { width: 0, height: 0 },
		bottomLeft: { width: 0, height: 0 },
		bottomRight: { width: 0, height: 0 },
	};

}

export function curtainHasMasks( curtain ) {

	return Number( curtain?.top ) > 0
		|| Number( curtain?.bottom ) > 0
		|| [ 'topLeft', 'topRight', 'bottomLeft', 'bottomRight' ]
			.some( corner => Number( curtain?.[ corner ]?.width ) > 0
				&& Number( curtain?.[ corner ]?.height ) > 0 );

}

function fittedCurtainSizes( first, second, limit ) {

	const total = first + second;
	if ( total <= limit || total <= 0 ) return [ first, second ];
	const scale = limit / total;
	return [ first * scale, second * scale ];

}

export function curtainClipPath( curtain ) {

	const top = Math.max( 0, Math.min( 100, Number( curtain?.top ) || 0 ) );
	const bottom = Math.max( 0, Math.min( 100 - top, Number( curtain?.bottom ) || 0 ) );
	const height = Math.max( 0, 100 - top - bottom );
	const [ topLeftWidth, topRightWidth ] = fittedCurtainSizes(
		Math.max( 0, Number( curtain?.topLeft?.width ) || 0 ),
		Math.max( 0, Number( curtain?.topRight?.width ) || 0 ),
		100,
	);
	const [ bottomLeftWidth, bottomRightWidth ] = fittedCurtainSizes(
		Math.max( 0, Number( curtain?.bottomLeft?.width ) || 0 ),
		Math.max( 0, Number( curtain?.bottomRight?.width ) || 0 ),
		100,
	);
	const [ topLeftHeight, bottomLeftHeight ] = fittedCurtainSizes(
		Math.max( 0, Number( curtain?.topLeft?.height ) || 0 ),
		Math.max( 0, Number( curtain?.bottomLeft?.height ) || 0 ),
		height,
	);
	const [ topRightHeight, bottomRightHeight ] = fittedCurtainSizes(
		Math.max( 0, Number( curtain?.topRight?.height ) || 0 ),
		Math.max( 0, Number( curtain?.bottomRight?.height ) || 0 ),
		height,
	);
	if ( height <= 0 ) return 'inset(50%)';
	const yTop = top;
	const yBottom = 100 - bottom;
	const points = [
		[ topLeftWidth, yTop ],
		[ 100 - topRightWidth, yTop ],
	];
	if ( topRightHeight > 0 ) points.push(
		[ 100 - topRightWidth, yTop + topRightHeight ],
		[ 100, yTop + topRightHeight ],
	);
	else points.push( [ 100, yTop ] );
	if ( bottomRightHeight > 0 ) points.push(
		[ 100, yBottom - bottomRightHeight ],
		[ 100 - bottomRightWidth, yBottom - bottomRightHeight ],
		[ 100 - bottomRightWidth, yBottom ],
	);
	else points.push( [ 100, yBottom ] );
	if ( bottomLeftHeight > 0 ) points.push(
		[ bottomLeftWidth, yBottom ],
		[ bottomLeftWidth, yBottom - bottomLeftHeight ],
		[ 0, yBottom - bottomLeftHeight ],
	);
	else points.push( [ 0, yBottom ] );
	if ( topLeftHeight > 0 ) points.push(
		[ 0, yTop + topLeftHeight ],
		[ topLeftWidth, yTop + topLeftHeight ],
	);
	else points.push( [ 0, yTop ] );
	const unique = points.filter( ( point, index ) => {

		const previous = points[ index - 1 ];
		return ! previous || point[ 0 ] !== previous[ 0 ] || point[ 1 ] !== previous[ 1 ];

	} );
	if ( unique.length > 1
		&& unique[ 0 ][ 0 ] === unique[ unique.length - 1 ][ 0 ]
		&& unique[ 0 ][ 1 ] === unique[ unique.length - 1 ][ 1 ] ) unique.pop();
	const round = value => Math.round( value * 100 ) / 100;
	return `polygon(${ unique.map( ( [ x, y ] ) => `${ round( x ) }% ${ round( y ) }%` ).join( ', ' ) })`;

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

export function bilibiliQualityLabelFromDimensions( widthValue, heightValue ) {

	const width = Number( widthValue );
	const height = Number( heightValue );
	const hasWidth = Number.isFinite( width ) && width > 0;
	const hasHeight = Number.isFinite( height ) && height > 0;
	if ( ! hasWidth && ! hasHeight ) return '--';
	if ( width >= 3840 || height >= 2160 ) return '4K';
	if ( width >= 2560 || height >= 1440 ) return '2K';
	if ( width >= 1920 || height >= 1080 ) return '1080P';
	if ( width >= 1280 || height >= 720 ) return '720P';
	if ( width >= 854 || height >= 480 ) return '480P';
	return '360P';

}

export function bilibiliQualityLabelFromQuality( value ) {

	const qn = Number( value );
	if ( qn >= 80 ) return '1080P';
	if ( qn >= 64 ) return '720P';
	if ( qn >= 32 ) return '480P';
	if ( qn >= 16 ) return '360P';
	return '--';

}

export function bilibiliQualityFromDimensions( widthValue, heightValue ) {

	const label = bilibiliQualityLabelFromDimensions( widthValue, heightValue );
	if ( label === '4K' || label === '2K' ) return 80;
	if ( label === '1080P' ) return 80;
	if ( label === '720P' ) return 64;
	if ( label === '480P' ) return 32;
	if ( label === '360P' ) return 16;
	return null;

}

export function bilibiliResolvedQuality(
	reportedQuality,
	activeQn,
	widthValue,
	heightValue,
	requestedQuality,
) {

	for ( const candidate of [ reportedQuality, activeQn ] ) {

		if ( candidate === null || candidate === undefined || candidate === '' ) continue;
		const value = Number( candidate );
		if ( Number.isFinite( value ) && value > 0 ) return value;

	}
	const dimensionsQuality = bilibiliQualityFromDimensions( widthValue, heightValue );
	if ( Number.isFinite( dimensionsQuality ) && dimensionsQuality > 0 ) return dimensionsQuality;
	const requested = Number( requestedQuality );
	return Number.isFinite( requested ) && requested >= 0 ? requested : null;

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

function localVideoPath( value ) {

	return String( value?.localPath ?? value?.path ?? '' ).trim();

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

function itemMetadata( source, value ) {

	const combined = { ...source, ...value };
	return {
		keywords: configuredKeywords( combined.keywords ),
		curtain: configuredCurtain( combined.curtain, combined.topCurtain, combined.bottomCurtain ),
		volumePercent: configuredVolumePercent(
			combined.volume ?? combined.volumePercent,
			configuredVolumePercent( source.volume, 100 ),
		),
	};

}

function normalizeBilibiliItems( items, source, fallbackBvid ) {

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
			sort: bilibiliSortValue( value.sort, source.sort ),
			...itemMetadata( source, value ),
		} );

	}
	return result;

}

export function videoSourceKey( source, fallback = '' ) {

	const platform = normalizeVideoPlatform( source?.platform ) || 'bilibili';
	if ( platform === 'local' ) {

		return String( source?.id || localVideoPath( source ) || source?.title || fallback );

	}
	return String( source?.url || source?.id || source?.bvid || fallback );

}

function normalizeLocalItems( items, source ) {

	const result = [];
	const fallbackPath = localVideoPath( source );
	for ( let i = 0; i < items.length; i ++ ) {

		const raw = items[ i ];
		if ( ! raw || typeof raw !== 'object' || Array.isArray( raw ) ) continue;
		const localPath = localVideoPath( raw ) || fallbackPath;
		if ( ! localPath ) continue;
		result.push( {
			platform: 'local',
			localPath,
			page: i + 1,
			title: String( raw.title || raw.part || source.title || '' ).trim(),
			durationSeconds: Number( raw.durationSeconds ?? raw.duration ) || 0,
			startSeconds: parseMediaTime( raw.startSeconds ?? raw.start ?? source.startSeconds ?? source.start ) ?? 0,
			endSeconds: parseMediaTime( raw.endSeconds ?? raw.end ?? source.endSeconds ?? source.end ),
			sort: bilibiliSortValue( raw.sort, source.sort ),
			...itemMetadata( source, raw ),
		} );

	}
	return result;

}

function normalizeSource( input, sources, defaultSource ) {

	const source = typeof input === 'string'
		? findBilibiliVideoSource( input, sources )
		: input || defaultSource || sources[ 0 ] || { url: FALLBACK_BVID };
	const platform = normalizeVideoPlatform( source.platform ) || 'bilibili';
	const grouped = Array.isArray( source.items ) && source.items.length > 0;
	if ( platform === 'local' ) {

		const configured = grouped ? normalizeLocalItems( source.items, source ) : [];
		if ( configured.length === 0 && localVideoPath( source ) ) {

			configured.push( normalizeLocalItems( [ {
				title: source.title || '',
				path: localVideoPath( source ),
				start: source.startSeconds ?? source.start,
				end: source.endSeconds ?? source.end,
				sort: source.sort,
			} ], source )[ 0 ] );

		}
		const items = stableBilibiliSort( configured.filter( Boolean ), ( item ) => item.sort );
		const requestedPath = localVideoPath( source );
		let startIndex = Number.isSafeInteger( Number( source.startIndex ) ) ? Number( source.startIndex ) : null;
		if ( startIndex === null ) {

			const match = requestedPath ? items.findIndex( item => item.localPath === requestedPath ) : -1;
			startIndex = match >= 0 ? match : 0;

		}
		startIndex = Math.max( 0, Math.min( Math.max( 0, items.length - 1 ), startIndex ) );
		const id = source.id || requestedPath || source.title || 'local-video';
		return {
			id,
			title: source.title || '',
			url: source.url || requestedPath || '',
			platform,
			volumePercent: configuredVolumePercent( source.volume, 100 ),
			localPath: requestedPath || items[ startIndex ]?.localPath || '',
			startPage: 1,
			parts: new Map(),
			items,
			startIndex,
			autoItems: false,
			totalPages: items.length,
			grouped,
		};

	}
	const selectorPage = typeof input === 'string' ? pageFromUrl( input ) : null;
	const bvid = source.bvid || source.url?.match?.( BVID_RE )?.[ 0 ] || String( source.url || '' ).match( BVID_RE )?.[ 0 ] || FALLBACK_BVID;
	const parts = normalizeParts( source.parts );
	const requestedPage = selectorPage ?? pageFromUrl( source.url ) ?? Number( source.startPage ) ?? 1;
	const startPage = Math.max( 1, Number.isSafeInteger( requestedPage ) ? requestedPage : 1 );
	const configured = Array.isArray( source.items ) && source.items.length
		? normalizeBilibiliItems( source.items, source, bvid )
		: parts.size
			? normalizeBilibiliItems( [ ...parts ].map( ( [ page, part ] ) => ( { bvid, page, title: part.title } ) ), source, bvid )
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
			...itemMetadata( source, {} ),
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
		platform: 'bilibili',
		volumePercent: configuredVolumePercent( source.volume, 100 ),
		bvid,
		startPage,
		parts: titleByPart,
		items,
		startIndex,
		autoItems,
		totalPages: items.length,
		grouped,
	};

}

export function bilibiliVideoPlaylist( sources = [] ) {

	const entries = [];
	for ( let sourceIndex = 0; sourceIndex < sources.length; sourceIndex ++ ) {

		const source = sources[ sourceIndex ];
		if ( source.display === false ) continue;
		const platform = normalizeVideoPlatform( source.platform ) || 'bilibili';
		const sourceBvid = platform === 'bilibili'
			? source.bvid || source.url?.match( BVID_RE )?.[ 0 ] || FALLBACK_BVID
			: '';
		const sourceLocalPath = platform === 'local' ? localVideoPath( source ) : '';
		const sourceItems = source.items?.length
			? source.items
			: platform === 'bilibili' && source.parts?.length
				? source.parts
				: [ {
					platform,
					bvid: sourceBvid,
					path: sourceLocalPath,
					page: pageFromUrl( source.url ) ?? source.startPage ?? 1,
					title: source.title || '',
					start: source.startSeconds ?? source.start,
					end: source.endSeconds ?? source.end,
				} ];
		const sortedItems = stableBilibiliSort( sourceItems, ( raw ) => bilibiliSortValue( raw?.sort, source.sort ) );
		const sourceKey = videoSourceKey( source, String( sourceIndex ) );
		for ( let itemIndex = 0; itemIndex < sortedItems.length; itemIndex ++ ) {

			const raw = sortedItems[ itemIndex ];
			const value = typeof raw === 'string' ? { title: raw } : raw || {};
			if ( value.display === false ) continue;
			const itemPlatform = value.platform === undefined ? platform : normalizeVideoPlatform( value.platform ) || platform;
			const bvid = itemPlatform === 'bilibili'
				? String( value.bvid || value.url || '' ).match( BVID_RE )?.[ 0 ] || sourceBvid
				: '';
			const localPath = itemPlatform === 'local'
				? localVideoPath( value ) || sourceLocalPath
				: '';
			if ( itemPlatform === 'local' && ! localPath ) continue;
			const page = itemPlatform === 'local'
				? 1
				: Math.max( 1, Number( value.page ?? value.p ?? source.startPage ) || 1 );
			const title = String( value.title || value.part || source.title || bvid || localPath || `视频 ${ itemIndex + 1 }` );
			const metadata = itemMetadata( source, value );
			entries.push( {
				source,
				sourceIndex,
				sourceBvid,
				sourceKey,
				platform: itemPlatform,
				raw,
				itemIndex,
				bvid,
				localPath,
				page,
				title,
				sort: bilibiliSortValue( value.sort, source.sort ),
				keywords: metadata.keywords,
				curtain: metadata.curtain,
				volumePercent: metadata.volumePercent,
				durationSeconds: Number( value.durationSeconds ?? value.duration ?? source.durationSeconds ?? source.duration ) || 0,
				startSeconds: parseMediaTime( value.startSeconds ?? value.start ?? source.startSeconds ?? source.start ) ?? 0,
				endSeconds: parseMediaTime( value.endSeconds ?? value.end ?? source.endSeconds ?? source.end ),
			} );

		}

	}
	return stableBilibiliSort( entries, ( entry ) => entry.sort );

}

export function bilibiliVideoDisplayTitle( sourceTitle, itemTitle ) {

	const source = normalizeBilibiliVideoTitle( sourceTitle );
	const item = normalizeBilibiliVideoTitle( itemTitle );
	if ( ! source ) return item;
	if ( ! item ) return source;
	if ( item.startsWith( source ) ) return item;
	return `${ source }${ item }`;

}

function normalizedControlQuery( value ) {

	return String( value || '' )
		.normalize( 'NFKC' )
		.toLocaleLowerCase( 'zh-CN' )
		.replace( /[\s\p{P}\p{S}]+/gu, '' );

}

function playlistEntryDisplayTitle( entry ) {

	const title = normalizeBilibiliVideoTitle( entry?.title );
	return entry?.source?.grouped
		? bilibiliVideoDisplayTitle( entry.source.title, title )
		: title;

}

export function resolvePlaylistQuery( playlist, query ) {

	const normalizedQuery = normalizedControlQuery( query );
	const entries = Array.isArray( playlist ) ? playlist : [];
	if ( ! normalizedQuery ) return { status: 'NOT_FOUND', index: -1, candidates: [] };
	const scored = entries.map( ( entry, index ) => {

		const title = normalizedControlQuery( playlistEntryDisplayTitle( entry ) );
		const itemTitle = normalizedControlQuery( entry?.title );
		const sourceTitle = normalizedControlQuery( entry?.source?.title );
		const keywords = ( Array.isArray( entry?.keywords ) ? entry.keywords : [] )
			.map( normalizedControlQuery )
			.filter( Boolean );
		let score = 0;
		if ( title === normalizedQuery || itemTitle === normalizedQuery ) score = 100;
		else if ( keywords.includes( normalizedQuery ) ) score = 85;
		else if ( title.startsWith( normalizedQuery ) || itemTitle.startsWith( normalizedQuery ) ) score = 80;
		else if ( title.includes( normalizedQuery ) || itemTitle.includes( normalizedQuery ) ) score = 70;
		else if ( normalizedQuery.includes( title ) && title ) score = 65;
		else if ( sourceTitle === normalizedQuery ) score = 60;
		else if ( keywords.some( keyword => keyword.includes( normalizedQuery )
			|| normalizedQuery.includes( keyword ) ) ) score = 55;
		return {
			index,
			title: playlistEntryDisplayTitle( entry ),
			score,
		};

	} ).filter( entry => entry.score > 0 );
	if ( ! scored.length ) return { status: 'NOT_FOUND', index: -1, candidates: [] };
	const bestScore = Math.max( ...scored.map( entry => entry.score ) );
	const best = scored.filter( entry => entry.score === bestScore );
	const candidates = best.slice( 0, 5 ).map( ( { index, title } ) => ( { index, title } ) );
	return best.length === 1
		? { status: 'UNIQUE', index: best[ 0 ].index, candidates }
		: { status: 'AMBIGUOUS', index: -1, candidates };

}

export function bilibiliCollectionTitle( entries = [] ) {

	const titles = entries
		.map( entry => normalizeBilibiliVideoTitle( entry?.title ) )
		.filter( Boolean );
	if ( ! titles.length ) return '';
	const full = titles.join( '、' );
	if ( Array.from( full ).length <= COLLECTION_TITLE_MAX_LENGTH ) return full;
	let visible = '';
	for ( const title of titles ) {

		const candidate = visible ? `${ visible }、${ title }` : title;
		if ( Array.from( candidate ).length <= COLLECTION_TITLE_MAX_LENGTH ) visible = candidate;
		else break;

	}
	const room = Math.max( 0, COLLECTION_TITLE_MAX_LENGTH - 1 );
	const lead = visible || titles[ 0 ];
	return `${ Array.from( lead ).slice( 0, room ).join( '' ) }…`;

}

export function groupBilibiliVideoPlaylist( entries = [] ) {

	const groups = [];
	let collection = null;
	for ( const entry of entries ) {

		const isCollection = Array.isArray( entry.source?.items ) && entry.source.items.length > 0;
		if ( ! isCollection ) {

			collection = null;
			groups.push( {
				collection: false,
				sourceKey: entry.sourceKey,
				source: entry.source,
				title: entry.title,
				entries: [ entry ],
			} );
			continue;

		}
		if ( ! collection || collection.sourceKey !== entry.sourceKey ) {

			collection = {
				collection: true,
				sourceKey: entry.sourceKey,
				source: entry.source,
				title: entry.source?.title || '',
				entries: [],
			};
			groups.push( collection );

		}
		collection.entries.push( entry );

	}
	for ( const group of groups ) {

		if ( ! group.collection ) continue;
		group.title = normalizeBilibiliVideoTitle( group.source?.title )
			|| bilibiliCollectionTitle( group.entries )
			|| group.entries[ 0 ]?.title
			|| '';

	}
	return groups;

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
		this._platform = normalizeVideoPlatform( this.defaultSource?.platform ) || 'bilibili';
		this.parts = new Map();
		this.items = [];
		this.playlist = bilibiliVideoPlaylist( this.sources );
		this.itemIndex = 0;
		this.bvid = '';
		this.localPath = '';
		this.page = 1;
		this.totalPages = 1;
		this._autoItems = false;
		this._loaded = false;
		this._metadataController = null;
		this._endTimer = null;
		this._mini = false;
		this._wide = false;
		this._widthTier = 2;
		this._configuredCurtain = configuredCurtain();
		this._curtainOpen = false;
		this._hasReadySource = false;
		this._progressInteraction = null;
		this._progressHoverRatio = null;
		this._keyboardActive = false;
		this._browserTvFullscreen = false;
		this.onItemChange = null;
		this.onPlaylistChange = null;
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
		this._resumeStartSeconds = null;
		this._resumePendingTarget = null;
		this._pauseGuardUntil = 0;
		this._pauseGuardTimer = 0;
		this._pendingPlaybackIntent = null;
		this._pendingSeekSeconds = null;
		this._loggedIn = false;
		this._preferredQuality = 80;
		this._mutedOverride = null;
		this._volumeOverride = null;
		this._volumePreference = 1;
		this._mutedPreference = false;
		this._volumeTimer = 0;
		this._volumeFeedbackTimer = 0;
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
			volumePercent: 100,
			effectiveVolume: 1,
		};

		this.el = document.createElement( 'section' );
		this.el.className = 'gm-bili-window tw-interactive';
		this.el.classList.toggle( 'is-electron', this._electron );
		this.el.dataset.pauseExempt = '';
		this.el.hidden = true;
		this.el.tabIndex = - 1;
		this.el.setAttribute( 'role', 'group' );
		this.el.setAttribute( 'aria-label', '视频小窗' );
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
						aria-label="视频"
						allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
						allowfullscreen
						loading="eager"
						referrerpolicy="strict-origin-when-cross-origin"
					></iframe>` }
					<div class="gm-bili-switching" hidden>
						<span>下一场</span>
						<strong></strong>
					</div>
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
							<button class="gm-bili-icon-button is-volume" type="button" tabindex="-1" aria-label="静音" aria-expanded="false">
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
		this.switching = this.el.querySelector( '.gm-bili-switching' );
		this.switchingTitle = this.switching.querySelector( 'strong' );
		this.iframe = this._electron ? this._createWebview( this._platform ) : this.el.querySelector( 'iframe' );
		if ( this._electron ) this.screen.append( this.iframe );
		this.titleLabel = this.el.querySelector( '.gm-bili-title' );
		this.previousButton = this.el.querySelector( '.is-previous' );
		this.nextButton = this.el.querySelector( '.is-next' );
		this._bindElectronControls();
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
			const toggleCurtainKey = this._keyboardActive && ! this._mini
				&& event.ctrlKey && ! event.shiftKey && ! event.metaKey && ! event.altKey
				&& ( event.code === 'KeyY' || String( event.key || '' ).toLowerCase() === 'y' );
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
			if ( toggleCurtainKey ) {

				event.preventDefault();
				event.stopImmediatePropagation();
				if ( ! event.repeat ) this.toggleCurtain();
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

	_createWebview( platform = this._platform ) {

		const frame = document.createElement( 'webview' );
		frame.className = 'gm-bili-frame';
		frame.setAttribute( 'partition', platform === 'local'
			? 'persist:anchor-tv-local'
			: 'persist:tidewater-bilibili' );
		frame.setAttribute( 'webpreferences', 'contextIsolation=yes,sandbox=yes,nodeIntegration=no' );
		frame.setAttribute( 'allow', 'autoplay; fullscreen; encrypted-media' );
		frame.setAttribute( 'allowfullscreen', '' );
		frame.setAttribute( 'referrerpolicy', 'strict-origin-when-cross-origin' );
		frame.dataset.platform = platform;
		frame.setAttribute( 'aria-label', platform === 'local' ? '本地视频' : '哔哩哔哩原视频页' );
		return frame;

	}

	_setPlatformState( platform ) {

		this._platform = normalizeVideoPlatform( platform ) || 'bilibili';
		this.el.dataset.platform = this._platform;
		this.el.classList.toggle( 'is-bilibili', this._platform === 'bilibili' );
		this.el.classList.toggle( 'is-local', this._platform === 'local' );
		if ( this._platform !== 'bilibili' ) this._setQualityMenuOpen( false );
		if ( this.qualityMenu && this._bilibiliQualityTemplate ) this._renderQualityMenu();
		return this._platform;

	}

	localSurfaceUrl( playbackId = this._playbackId ) {

		const base = globalThis.location?.href || 'http://127.0.0.1:5192/anchor-tv/index.html';
		const url = new URL( './local-player.html', base );
		url.searchParams.set( 'playbackId', String( playbackId ) );
		url.searchParams.set( 'revision', String( Date.now() ) );
		return url.href;

	}

	localMediaUrl( source = this.source ) {

		const localPath = localVideoPath( source );
		if ( ! localPath ) return '';
		const origin = globalThis.location?.origin || 'http://127.0.0.1:5192';
		const url = new URL( '/api/anchor-tv/local-media', origin );
		url.searchParams.set( 'path', localPath );
		return url.href;

	}

	setConfiguredCurtain( curtain ) {

		this._configuredCurtain = configuredCurtain( curtain );
		this._curtainOpen = curtainHasMasks( this._configuredCurtain );
		return this._syncCurtainClipPath();

	}

	toggleCurtain( force ) {

		this._curtainOpen = force === undefined ? ! this._curtainOpen : Boolean( force );
		return this._syncCurtainClipPath();

	}

	_syncCurtainClipPath() {

		const hasMasks = curtainHasMasks( this._configuredCurtain );
		const clipped = this._curtainOpen && hasMasks;
		const clipPath = clipped ? curtainClipPath( this._configuredCurtain ) : '';
		this.screen.dataset.curtain = clipped ? '1' : '0';
		this.screen.dataset.curtainConfigured = hasMasks ? '1' : '0';
		this.screen.dataset.curtainTop = String( this._configuredCurtain.top || 0 );
		this.screen.dataset.curtainBottom = String( this._configuredCurtain.bottom || 0 );
		if ( this.iframe ) this.iframe.style.clipPath = clipPath;
		return { open: this._curtainOpen, configured: hasMasks, clipPath };

	}

	_showSwitchingCard() {

		if ( ! this.switching || ! this.switchingTitle ) return false;
		const title = this.currentVideoTitle();
		if ( ! title ) return false;
		this.switchingTitle.textContent = title;
		this.switching.hidden = false;
		this.switching.classList.add( 'is-visible' );
		return true;

	}

	_hideSwitchingCard() {

		if ( ! this.switching ) return false;
		this.switching.classList.remove( 'is-visible' );
		this.switching.hidden = true;
		return true;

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
		this._bilibiliQualityTemplate = this.qualityMenu.innerHTML;
		this.volumeControl = this.el.querySelector( '.gm-bili-volume-control' );
		this.volumeButton = this.el.querySelector( '.is-volume' );
		this.volumeSlider = this.el.querySelector( '.gm-bili-volume-slider' );
		this.volumeValue = this.el.querySelector( '.gm-bili-volume-value' );
		this.fullscreenButton = this.el.querySelector( '.is-fullscreen' );
		this.playButton.addEventListener( 'click', () => {

			this.togglePlayback();

		} );
		this._bindProgressInput( this.progress );
		this._bindProgressInput( this.edgeProgress );
		const showProgressTooltip = ( event ) => this._showProgressTooltip( event.clientX );
		this.progress.addEventListener( 'pointerenter', showProgressTooltip );
		this.progress.addEventListener( 'pointermove', showProgressTooltip );
		this.progress.addEventListener( 'pointerdown', showProgressTooltip );
		this.progress.addEventListener( 'pointerleave', () => this._hideProgressTooltip() );
		this.qualityButton.addEventListener( 'click', () => {

			if ( this._platform === 'local' ) return;
			this._setQualityMenuOpen( this.qualityMenu.hidden );

		} );
		this.qualityMenu.addEventListener( 'click', ( event ) => {

			const item = event.target?.closest?.( '[data-quality]' );
			if ( ! item || item.disabled ) return;
			void this._chooseQuality( Number( item.dataset.quality ) );

		} );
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
			if ( ! this._sendCommand( { type: 'seek', time: target, allowAdvance: false } ) ) {

				this._pendingSeekSeconds = target;

			} else {

				this._pendingSeekSeconds = null;

			}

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
		if ( ! this._sendCommand( { type: 'seek', time: target, allowAdvance: false } ) ) {

			this._pendingSeekSeconds = target;

		} else {

			this._pendingSeekSeconds = null;

		}
		this._syncPlaybackControls();
		return true;

	}

	adjustVolumeBy( delta ) {

		const current = Math.round( this._playback.volume * 100 );
		this.setVolumePercent( current + Number( delta || 0 ) );
		this.showVolumeFeedback( VOLUME_FEEDBACK_MS );

	}

	controlSnapshot() {

		return {
			attached: Boolean( this._frameReady && Number( this._playback.width ) > 0 ),
			title: this.currentVideoTitle(),
			playing: ! this._playback.paused,
			paused: Boolean( this._playback.paused ),
			volumePercent: Math.round(
				Math.max( 0, Math.min( 1, Number( this._playback.volume ) || 0 ) ) * 100,
			),
		};

	}

	mediaControl( action, options = {} ) {

		const normalizedAction = String( action || '' ).trim().toUpperCase();
		if ( normalizedAction === 'PAUSE' || normalizedAction === 'RESUME' ) {

			const paused = normalizedAction === 'PAUSE';
			if ( ! paused && this._mini ) {

				this.expandFromMini( { load: true, autoplay: true } );

			} else if ( Boolean( this._playback.paused ) !== paused ) {

				this.togglePlayback();

			}
			return { status: 'APPLIED', action: normalizedAction, ...this.controlSnapshot() };

		}
		if ( normalizedAction === 'SET_VOLUME' ) {

			const percent = Math.max( 0, Math.min( 100, Number( options.volumePercent ) || 0 ) );
			this.setVolumePercent( percent );
			return { status: 'APPLIED', action: normalizedAction, ...this.controlSnapshot() };

		}
		if ( normalizedAction === 'ADJUST_VOLUME' ) {

			const current = Math.round(
				Math.max( 0, Math.min( 1, Number( this._playback.volume ) || 0 ) ) * 100,
			);
			const delta = Math.max( -100, Math.min( 100, Number( options.deltaPercent ) || 0 ) );
			const percent = Math.max( 0, Math.min( 100, current + delta ) );
			this.setVolumePercent( percent );
			return { status: 'APPLIED', action: normalizedAction, ...this.controlSnapshot() };

		}
		if ( normalizedAction === 'NEXT' || normalizedAction === 'PREVIOUS' ) {

			if ( this.playlist.length <= 1 ) {

				return {
					status: 'UNAVAILABLE',
					action: normalizedAction,
					message: '当前没有上一集或下一集',
					...this.controlSnapshot(),
				};

			}
			const changed = this._movePlaylist( normalizedAction === 'NEXT' ? 1 : - 1 );
			return {
				status: changed ? 'ACCEPTED' : 'UNAVAILABLE',
				action: normalizedAction,
				message: changed ? '切换已发出，等待播放器确认' : '播放列表没有完成切换',
				...this.controlSnapshot(),
			};

		}
		if ( normalizedAction === 'PLAY_TITLE' ) {

			const query = String( options.query || '' ).trim();
			const resolved = resolvePlaylistQuery( this.playlist, query );
			if ( resolved.status !== 'UNIQUE' ) {

				return {
					status: resolved.status,
					action: normalizedAction,
					message: resolved.status === 'AMBIGUOUS'
						? '片名匹配到多个条目' : '播放目录中没有匹配的片名',
					candidates: resolved.candidates,
					...this.controlSnapshot(),
				};

			}
			const entry = this.playlist[ resolved.index ];
			this.selectSource( entry.source, {
				autoplay: true,
				itemIndex: entry.itemIndex,
			} );
			return {
				status: 'ACCEPTED',
				action: normalizedAction,
				message: '播放请求已发出，等待播放器确认',
				...this.controlSnapshot(),
			};

		}
		return {
			status: 'REJECTED',
			action: normalizedAction,
			message: '不支持的播放器动作',
			...this.controlSnapshot(),
		};

	}

	showVolumeFeedback( duration = VOLUME_FEEDBACK_MS ) {

		clearTimeout( this._volumeFeedbackTimer );
		this.el.classList.add( 'is-volume-feedback' );
		this.volumeButton.setAttribute( 'aria-expanded', 'true' );
		if ( Number( duration ) > 0 ) {

			this._volumeFeedbackTimer = setTimeout(
				() => this.hideVolumeFeedback(),
				Number( duration ),
			);

		}

	}

	hideVolumeFeedback() {

		clearTimeout( this._volumeFeedbackTimer );
		this._volumeFeedbackTimer = 0;
		this.el.classList.remove( 'is-volume-feedback' );
		this.volumeButton.setAttribute( 'aria-expanded', 'false' );

	}

	setVolumePercent( value ) {

		const percent = Math.max( 0, Math.min( 100, Number( value ) || 0 ) );
		this._playback.volume = percent / 100;
		this._volumeOverride = percent / 100;
		this._volumePreference = percent / 100;
		if ( percent > 0 ) {

			this._playback.muted = false;
			this._mutedOverride = false;
			this._mutedPreference = false;

		}
		this._syncPlaybackControls();
		clearTimeout( this._volumeTimer );
		this._volumeTimer = setTimeout( () => void this._setElectronVolume( percent ), 45 );

	}

	togglePlayback() {

		this._stopPauseGuard();
		const paused = ! this._playback.paused;
		this._playback.paused = paused;
		this._syncPlaybackControls();
		if ( ! this._sendCommand( { type: paused ? 'pause' : 'play' } ) ) {

			this._pendingPlaybackIntent = paused ? 'pause' : 'play';

		} else {

			this._pendingPlaybackIntent = null;

		}
		return true;

	}

	async _refreshLoginState() {

		if ( this._platform !== 'bilibili' ) {

			this._setLoginState( false );
			return false;

		}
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
		if ( busy ) this._setQualityStatus( announce ? `正在切换至 ${ bilibiliQualityLabelFromQuality( qn ) }…` : '' );

	}

	_renderQualityMenu() {

		if ( ! this.qualityItems ) return;
		if ( this._platform === 'local' ) {

			this.qualityCurrent.textContent = bilibiliQualityLabelFromDimensions(
				this._playback.width,
				this._playback.height,
			);
			return;

		}
		if ( this.qualityMenu.dataset.platform !== 'bilibili' && this._bilibiliQualityTemplate ) {

			this.qualityMenu.innerHTML = this._bilibiliQualityTemplate;
			this.qualityMenu.dataset.platform = 'bilibili';
			this.qualityItems = [ ...this.qualityMenu.querySelectorAll( '[data-quality]' ) ];

		}
		const actualWidth = Number( this._playback.width ) || 0;
		const actualHeight = Number( this._playback.height ) || 0;
		const selectedQuality = Number.isFinite( this._selectedQuality )
			? this._selectedQuality : bilibiliQualityFromDimensions( actualWidth, actualHeight );
		for ( const item of this.qualityItems ) {

			const qn = Number( item.dataset.quality );
			const requiresLogin = qn >= 64;
			const locked = requiresLogin && ! this._loggedIn;
			item.classList.toggle( 'is-locked', locked );
			item.querySelector( '.gm-bili-quality-login' )?.toggleAttribute( 'hidden', ! locked );
			item.classList.toggle( 'is-current', selectedQuality !== null && qn === selectedQuality );

		}

	}

	async _chooseQuality( qn ) {

		this._setQualityMenuOpen( false );
		if ( this._platform === 'local' ) return false;
		this._preferredQuality = qn;
		if ( qn >= 64 && ! this._loggedIn ) {

			this._setQualityStatus( `${ bilibiliQualityLabelFromQuality( qn ) } 需要登录 · 正在打开 B站登录`, 'pending' );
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

				this._setQualityStatus( `登录成功 · 正在重新加载并切换至 ${ bilibiliQualityLabelFromQuality( quality ) }`, 'pending' );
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
		const currentLocalPath = this.localPath || localVideoPath( current );
		const currentPlatform = this._platform;
		const currentPage = this.page || current?.page;
		const liveParts = new Map( this.parts );
		this.config = config;
		this.sources = config.sources || [];
		this.defaultSource = bilibiliDefaultSource( config );
		this.playlist = bilibiliVideoPlaylist( this.sources );
		const playlistIndex = this.playlist.findIndex( entry => {

			if ( entry.platform !== currentPlatform ) return false;
			if ( currentPlatform === 'local' ) return Boolean( currentLocalPath && entry.localPath === currentLocalPath );
			return entry.bvid === currentBvid && entry.page === currentPage;

		} );
		if ( playlistIndex >= 0 ) {

			const entry = this.playlist[ playlistIndex ];
			const source = normalizeSource( entry.source, this.sources, this.defaultSource );
			if ( currentPlatform === 'bilibili' && currentBvid === this.bvid ) {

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
			this.itemIndex = Math.max( 0, this.items.findIndex( item => {

				const platform = normalizeVideoPlatform( item.platform ) || this._platform;
				if ( platform !== currentPlatform ) return false;
				if ( platform === 'local' ) return Boolean( currentLocalPath && localVideoPath( item ) === currentLocalPath );
				return item.bvid === currentBvid && item.page === currentPage;

			} ) );
			const activeItem = this.items[ this.itemIndex ] || {};
			const activePlatform = normalizeVideoPlatform( activeItem.platform ) || normalizeVideoPlatform( source.platform ) || 'bilibili';
			this._setPlatformState( activePlatform );
			this._ensureFramePlatform( activePlatform );
			this.bvid = activePlatform === 'bilibili' ? String( activeItem.bvid || '' ) : '';
			this.localPath = activePlatform === 'local' ? localVideoPath( activeItem ) : '';
			this.page = activePlatform === 'local' ? 1 : Math.max( 1, Number( activeItem.page ) || 1 );
			this.setConfiguredCurtain( activeItem.curtain );
			this._sendCommand( {
				type: 'volume-percent',
				volumePercent: configuredVolumePercent( activeItem.volumePercent, 100 ),
			} );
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
			void this.loadPartMetadata();
			return true;

		}
		if ( ! current || this.el.hidden || this._mini ) {

			this.setSource( this.defaultSource );
			void this.loadPartMetadata();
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

	_replaceIframe( platform = this._platform ) {

		const next = this._electron ? this._createWebview( platform ) : this.iframe.cloneNode( false );
		next.dataset.platform = platform;
		next.removeAttribute( 'src' );
		this.iframe.replaceWith( next );
		this.iframe = next;
		this._frameReady = false;
		this._loaded = false;
		this.el.classList.remove( 'is-loaded' );
		this._bindIframe( next );
		this._syncCurtainClipPath();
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

		const sourceKey = videoSourceKey( this.source );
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

	_stopPauseGuard() {

		if ( this._pauseGuardTimer ) clearInterval( this._pauseGuardTimer );
		this._pauseGuardTimer = 0;
		this._pauseGuardUntil = 0;

	}

	_startPauseGuard() {

		this._stopPauseGuard();
		if ( this._autoplay ) return;
		this._pauseGuardUntil = performance.now() + 3500;
		const enforce = () => {

			if ( this._autoplay || performance.now() >= this._pauseGuardUntil || this._mini || this.el.hidden ) {

				if ( performance.now() >= this._pauseGuardUntil ) this._stopPauseGuard();
				return;

			}
			this._playback.paused = true;
			this._syncPlaybackControls();
			this._sendCommand( { type: 'pause' } );

		};
		enforce();
		this._pauseGuardTimer = window.setInterval( enforce, 200 );

	}

	enterMini() {

		if ( this.el.hidden || this._mini ) return false;
		const item = this.items[ this.itemIndex ];
		const configuredStart = parseMediaTime( item?.startSeconds ?? item?.start ) ?? 0;
		this._resumeStartSeconds = Math.max( configuredStart, Number( this._playback.currentTime ) || 0 );
		this._stopPauseGuard();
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

		return this.expandFromMini( { load: true, autoplay: false } );

	}

	expandFromMini( { load = true, autoplay = false, startSeconds = null } = {} ) {

		if ( ! this._mini ) return false;
		this._mini = false;
		this.el.classList.remove( 'is-mini' );
		this.host.classList.remove( 'has-bilibili-mini' );
		this.el.classList.remove( 'is-loaded' );
		this._loaded = false;
		if ( load ) {

			this._replaceIframe( this._platform );
			this._autoplay = Boolean( autoplay );
			this._startPauseGuard();
			const item = this.items[ this.itemIndex ] || {};
			const requestedStart = parseMediaTime( startSeconds );
			const configuredStart = parseMediaTime( item.startSeconds ?? item.start ) ?? 0;
			this._resumeStartSeconds = Math.max( 0, requestedStart ?? this._resumeStartSeconds ?? configuredStart );
			this._resumePendingTarget = this._resumeStartSeconds > 0 ? this._resumeStartSeconds : null;
			this.src = this._platform === 'local'
				? this.localSurfaceUrl( this._playbackId )
				: this._electron
					? bilibiliVideoPageUrl( this.bvid, this.page, { startSeconds: this._resumeStartSeconds } )
					: bilibiliPlayerUrl( this.bvid, this.page, { autoplay: this._autoplay, startSeconds: this._resumeStartSeconds } );
			this.iframe.src = this.src;
			void this.loadPartMetadata();
			this.announceCurrentVideoTitle();

		}
		this._emitDisplayState();
		return true;

	}

	_itemDisplayTitle( current, fallback = '' ) {

		const itemTitle = current.title
			|| ( this._platform === 'bilibili' ? this.parts.get( current.page )?.title : '' )
			|| ( this._platform === 'local' ? this.source?.title : '' )
			|| fallback;
		const displayTitle = this.source?.grouped
			? bilibiliVideoDisplayTitle( this.source?.title || '', itemTitle )
			: itemTitle;
		return normalizeBilibiliVideoTitle( displayTitle );

	}

	currentVideoTitle() {

		const current = this.items[ this.itemIndex ] || { page: this.page, title: '' };
		return this._itemDisplayTitle( current );

	}

	currentVideoContext() {

		const title = this.currentVideoTitle();
		if ( this.el.hidden || ! title ) return null;
		const timeline = this._controlTimeline();
		const item = this.items[ this.itemIndex ];
		const progressSeconds = Math.max( 0, Math.floor( Number( timeline.current ) || 0 ) );
		const durationSeconds = Number.isFinite( timeline.duration ) && timeline.duration > 0
			? Math.floor( timeline.duration ) : null;
		return { title, keywords: item?.keywords || [], progressSeconds, durationSeconds };

	}

	restorePlaybackPosition( itemIndex, positionSeconds ) {

		if ( ! Number.isSafeInteger( itemIndex ) || itemIndex < 0 || itemIndex >= this.items.length ) return false;
		this._useItem( itemIndex, {
			autoplay: false,
			startSeconds: Number.isFinite( Number( positionSeconds ) ) ? Number( positionSeconds ) : null,
		} );
		return true;

	}

	playbackPersistenceState() {

		const item = this.items[ this.itemIndex ];
		if ( ! item ) return null;
		const configuredStart = parseMediaTime( item.startSeconds ?? item.start ) ?? 0;
		const positionSeconds = Math.max(
			configuredStart,
			Number( this._resumeStartSeconds ) || Number( this._playback.currentTime ) || configuredStart,
		);
		return {
			version: 1,
			sourceKey: videoSourceKey( this.source ),
			platform: this._platform,
			itemIndex: this.itemIndex,
			bvid: this.bvid || '',
			localPath: this.localPath || '',
			page: this._platform === 'local' ? 1 : this.page,
			title: this.currentVideoTitle(),
			keywords: item.keywords || [],
			positionSeconds: Math.max( 0, Math.floor( positionSeconds ) ),
			durationSeconds: Number.isFinite( this._playback.duration ) && this._playback.duration > 0
				? Math.floor( this._playback.duration ) : null,
			updatedAtMs: Date.now(),
		};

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

	_useItem( index, { autoplay = false, startSeconds = null } = {} ) {

		this._clearItemEndTimer();
		this._advancing = false;
		this._qualityRequestId ++;
		this._qualityPending = null;
		this._setQualityBusy( false );
		this._setQualityStatus( '' );
		this.itemIndex = Math.min( this.items.length - 1, Math.max( 0, Number( index ) || 0 ) );
		this._playbackId ++;
		this._pendingPlaybackIntent = null;
		this._pendingSeekSeconds = null;
		const item = this.items[ this.itemIndex ];
		const platform = normalizeVideoPlatform( item.platform ) || this._platform;
		this._setPlatformState( platform );
		this._ensureFramePlatform( platform );
		this.bvid = platform === 'bilibili' ? String( item.bvid || '' ) : '';
		this.localPath = platform === 'local' ? localVideoPath( item ) : '';
		this.page = platform === 'local' ? 1 : Math.max( 1, Number( item.page ) || 1 );
		this.setConfiguredCurtain( item.curtain );
		const configuredStart = parseMediaTime( item.startSeconds ?? item.start ) ?? 0;
		const requestedStart = parseMediaTime( startSeconds );
		this._resumeStartSeconds = Math.max( 0, requestedStart ?? configuredStart );
		this._resumePendingTarget = this._resumeStartSeconds > 0 ? this._resumeStartSeconds : null;
		this._autoplay = autoplay;
		this.src = platform === 'local'
			? this.localSurfaceUrl( this._playbackId )
			: this._electron
				? bilibiliVideoPageUrl( this.bvid, this.page, { startSeconds: this._resumeStartSeconds } )
				: bilibiliPlayerUrl( this.bvid, this.page, { autoplay, startSeconds: this._resumeStartSeconds } );
		this.iframe.setAttribute( 'aria-label', platform === 'local'
			? `本地视频 ${ this.currentVideoTitle() }`
			: `哔哩哔哩视频 ${ this.bvid }` );
		this._playback = {
			currentTime: 0,
			duration: null,
			paused: true,
			width: 0,
			height: 0,
			muted: false,
			volume: 1,
			volumePercent: 100,
			effectiveVolume: 1,
		};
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

	_ensureFramePlatform( platform ) {

		if ( this.iframe?.dataset.platform === platform ) return false;
		this._replaceIframe( platform );
		return true;

	}

	_navigate() {

		if ( ! this.iframe ) return;
		if ( this.iframe.getAttribute( 'src' ) === this.src ) return;
		this._qualityRequestId ++;
		this._qualityPending = null;
		this._setQualityBusy( false );
		if ( this._hasReadySource ) this._showSwitchingCard();
		this.el.classList.remove( 'is-loaded' );
		this._loaded = false;
		this._frameReady = false;
		this._qualityRequestKey = null;
		this._qualityPending = null;
		this._scrubbing = false;
		this._scrubValue = null;
		this._seekTarget = null;
		this._seekTargetUntil = 0;
		this._syncCurtainClipPath();
		this.iframe.src = this.src;

	}

	_sendCommand( command ) {

		if ( ! this._electron || ! this._frameReady || ! this.iframe?.send || this._mini || this.el.hidden ) return false;
		this.iframe.send( ELECTRON_COMMAND_CHANNEL, command );
		return true;

	}

	async _requestElectronQuality( qn, { automatic = false } = {} ) {

		if ( this._platform !== 'bilibili' ) return false;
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
				const finalWidth = Math.max( 0, Number( final.width ) || 0 );
				const finalHeight = Math.max( 0, Number( final.height ) || 0 );
				const finalQuality = bilibiliResolvedQuality(
					result?.quality,
					final?.activeQn,
					finalWidth,
					finalHeight,
					qn,
				);
				if ( finalHeight > 0 ) {

					this._playback.height = finalHeight;
					this._playback.width = finalWidth || this._playback.width;
					this.el.dataset.videoHeight = String( finalHeight );

				}
				if ( Number.isFinite( finalQuality ) && finalQuality > 0 ) {

					this.el.dataset.bilibiliQuality = String( finalQuality );

				}
				if ( result?.ok ) {

					this._selectedQuality = Number.isFinite( finalQuality ) && finalQuality > 0 ? finalQuality : qn;
					const actualLabel = bilibiliQualityLabelFromQuality( this._selectedQuality ) !== '--'
						? bilibiliQualityLabelFromQuality( this._selectedQuality )
						: bilibiliQualityLabelFromDimensions( finalWidth, finalHeight );
					this.qualityCurrent.textContent = actualLabel;
					this._setQualityStatus( automatic ? '' : `已切换至 ${ actualLabel }`, 'success', 4000 );
					this._renderQualityMenu();
					this._syncPlaybackControls();
					return true;

				}
				const actualLabel = bilibiliQualityLabelFromDimensions( finalWidth, finalHeight ) !== '--'
					? bilibiliQualityLabelFromDimensions( finalWidth, finalHeight )
					: bilibiliQualityLabelFromQuality( finalQuality );
				const target = bilibiliQualityLabelFromQuality( qn );
				if ( Number.isFinite( finalQuality ) && finalQuality > 0 ) this._selectedQuality = finalQuality;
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

					this._setQualityStatus( `${ bilibiliQualityLabelFromQuality( qn ) } 切换失败 · ${ error?.message || String( error ) }`, 'error', 7000 );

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

		this._mutedPreference = Boolean( muted );
		if ( this._platform !== 'bilibili' ) {

			this._playback.muted = Boolean( muted );
			this._mutedOverride = Boolean( muted );
			this._syncPlaybackControls();
			this._sendCommand( { type: 'mute', muted } );
			return true;

		}
		const bridge = globalThis.tidewaterElectron;
		if ( bridge?.setBilibiliMuted ) {

			try {

				const result = await bridge.setBilibiliMuted( muted );
				if ( result?.ok ) {

					this._playback.muted = Boolean( result.muted );
					this._mutedOverride = Boolean( result.muted );
					this._mutedPreference = Boolean( result.muted );
					this._syncPlaybackControls();
					return true;

				}

			} catch {}

		}
		this._playback.muted = Boolean( muted );
		this._mutedOverride = Boolean( muted );
		this._syncPlaybackControls();
		this._sendCommand( { type: 'mute', muted } );
		return false;

	}

	async _setElectronVolume( percent ) {

		const volume = Math.max( 0, Math.min( 1, Number( percent ) / 100 ) );
		if ( this._platform !== 'bilibili' ) {

			this._sendCommand( { type: 'volume', volume } );
			return false;

		}
		const bridge = globalThis.tidewaterElectron;
		if ( bridge?.setBilibiliVolume ) {

			try {

				const result = await bridge.setBilibiliVolume( volume );
				if ( result?.ok ) {

					this._playback.volume = Number( result.volume );
					this._playback.muted = Boolean( result.muted );
					this._mutedOverride = Boolean( result.muted );
					this._volumeOverride = Number( result.volume );
					this._volumePreference = Number( result.volume );
					this._mutedPreference = Boolean( result.muted );
					this._playback.volumePercent = configuredVolumePercent(
						this.items[ this.itemIndex ]?.volumePercent,
						100,
					);
					this._playback.effectiveVolume = effectiveVideoVolume(
						this._playback.volume,
						this._playback.volumePercent,
						this._playback.muted,
					);
					this._syncPlaybackControls();
					this._sendCommand( { type: 'volume', volume } );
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
			platform: this._platform,
			bvid: this.bvid,
			localPath: this.localPath,
			mediaUrl: this._platform === 'local' ? this.localMediaUrl( item ) : '',
			page: this.page,
			startSeconds: Number( this._resumeStartSeconds ) || 0,
			endSeconds: Number.isFinite( Number( item?.endSeconds ) ) ? Number( item.endSeconds ) : null,
			preferredQuality: this._preferredQuality,
			requestQuality: this._platform === 'bilibili' && ( this._loggedIn || this._preferredQuality <= 32 ),
			playbackId: this._playbackId,
			volume: this._volumePreference,
			volumePercent: configuredVolumePercent( item?.volumePercent, 100 ),
			muted: this._mutedPreference,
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
		if ( message.type === 'player-toggle-playback' ) {

			if ( this._mini || this.el.hidden ) return;
			this._setKeyboardActive( true );
			this._emitInteract( { source: 'player' } );
			this.togglePlayback();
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

			if ( message.type === 'video-ready' ) {

				const playbackId = Number( message.playbackId );
				if ( Number.isFinite( playbackId ) && playbackId !== this._playbackId ) return;
				if ( message.attached && Number( message.width ) > 0 && Number( message.height ) > 0 ) {

					this._hasReadySource = true;
					this._hideSwitchingCard();

				}

			}
			this._frameReady = true;
			this._syncElectronConfig();
			if ( this._pendingSeekSeconds !== null ) {

				this._sendCommand( { type: 'seek', time: this._pendingSeekSeconds, allowAdvance: false } );
				this._pendingSeekSeconds = null;

			}
			if ( this._pendingPlaybackIntent ) {

				if ( this._pendingPlaybackIntent === 'play' ) this._stopPauseGuard();
				this._sendCommand( { type: this._pendingPlaybackIntent } );
				this._pendingPlaybackIntent = null;

			}
			if ( performance.now() < this._pauseGuardUntil && ! this._autoplay ) {

				this._playback.paused = true;
				this._sendCommand( { type: 'pause' } );
				this._syncPlaybackControls();

			}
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
				volumePercent: configuredVolumePercent( message.volumePercent, 100 ),
				effectiveVolume: Number.isFinite( Number( message.effectiveVolume ) )
					? Number( message.effectiveVolume )
					: effectiveVideoVolume(
						this._volumeOverride ?? reportedVolume,
						message.volumePercent,
						this._mutedOverride ?? reportedMuted,
					),
			};
			const currentItem = this.items[ this.itemIndex ];
			const configuredStart = parseMediaTime( currentItem?.startSeconds ?? currentItem?.start ) ?? 0;
			if ( ! this._mini && ! this.el.hidden ) {

				const pendingTarget = Number( this._resumePendingTarget );
				if ( Number.isFinite( pendingTarget ) && pendingTarget > 0 && currentTime + 2 < pendingTarget ) {

					this._resumeStartSeconds = Math.max( configuredStart, pendingTarget );

				} else {

					this._resumePendingTarget = null;
					this._resumeStartSeconds = Math.max( configuredStart, currentTime );

				}

			}
			if ( performance.now() < this._pauseGuardUntil && ! this._autoplay && ! message.paused ) {

				this._playback.paused = true;
				this._sendCommand( { type: 'pause' } );
				this._syncPlaybackControls();

			}
			const reportedQuality = message.quality === null || message.quality === undefined
				? Number.NaN : Number( message.quality );
			if ( this._platform === 'bilibili' && Number.isFinite( reportedQuality ) && reportedQuality >= 0 ) {

				this._selectedQuality = reportedQuality;
				this.el.dataset.bilibiliQuality = String( reportedQuality );

			}
			if ( message.attached ) {

				this._hasReadySource = true;
				this._hideSwitchingCard();
				this._loaded = true;
				this.el.classList.add( 'is-loaded' );
				const requested = this._preferredQuality;
				const key = `${ this.bvid }:${ this.page }:${ requested }`;
				if ( this._platform === 'bilibili'
					&& ( this._loggedIn || requested <= 32 )
					&& this._qualityRequestKey !== key
					&& this._qualityPending === null ) {

					this._qualityRequestKey = key;
					void this._requestElectronQuality( requested, { automatic: true } );

				}

			}
			if ( this._platform === 'bilibili' && Number.isFinite( playbackId ) && this._danmakuPlaybackId !== playbackId ) {

				this._danmakuPlaybackId = playbackId;
				void globalThis.tidewaterElectron?.disableBilibiliDanmaku?.();

			}
			if ( this._platform === 'bilibili' ) {

				const selectedLabel = bilibiliQualityLabelFromQuality( this._selectedQuality );
				this.qualityCurrent.textContent = selectedLabel !== '--'
					? selectedLabel
					: bilibiliQualityLabelFromDimensions( this._playback.width, this._playback.height );
				this._renderQualityMenu();

			} else {

				this._setQualityMenuOpen( false );
				this.qualityCurrent.textContent = bilibiliQualityLabelFromDimensions(
					this._playback.width,
					this._playback.height,
				);

			}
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

			const label = this._platform === 'local' ? 'Local video' : 'Bilibili';
			console.warn( `${ label } playback error`, message.message );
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
		const volumePercent = muted ? 0 : Math.round( this._playback.volume * 100 );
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

		if ( this._platform === 'local' ) return null;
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

		this._stopPauseGuard();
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
		const currentTitle = this._itemDisplayTitle(
			current,
			this._platform === 'local' ? '本地视频' : `第 ${ current.page } P`,
		);
		const position = this.itemIndex + 1;
		this.titleLabel.textContent = currentTitle;
		const playlistIndex = this._playlistIndex();
		const length = this.playlist.length;
		const cyclic = playlistIndex >= 0 && length > 1;
		const nextIndex = cyclic ? ( playlistIndex + 1 ) % length : -1;
		const previousIndex = cyclic ? ( playlistIndex - 1 + length ) % length : -1;
		const next = cyclic ? this.playlist[ nextIndex ] : null;
		const previous = cyclic ? this.playlist[ previousIndex ] : null;
		const nextTitle = next
			? next.source?.grouped
				? bilibiliVideoDisplayTitle( next.source.title, next.title )
				: next.title
			: '';
		const previousTitle = previous
			? previous.source?.grouped
				? bilibiliVideoDisplayTitle( previous.source.title, previous.title )
				: previous.title
			: '';
		this.nextButton.disabled = ! next;
		this.nextButton.setAttribute( 'aria-label', next ? `下一集：${ nextTitle }（${ nextIndex + 1 }/${ length }） · 快捷键 ]` : '没有其他视频' );
		this.previousButton.disabled = ! previous;
		this.previousButton.setAttribute( 'aria-label', previous ? `上一集：${ previousTitle }（${ previousIndex + 1 }/${ length }）` : '没有其他视频' );

	}

	dispose() {

		this._stopPauseGuard();
		this._unsubscribeInvalidVideo?.();
		window.removeEventListener( 'keydown', this._onShortcut, true );
		window.removeEventListener( 'blur', this._onWindowBlur );
		if ( this._onQualityOutside ) document.removeEventListener( 'pointerdown', this._onQualityOutside, true );
		if ( this._onDocumentPointerDown ) document.removeEventListener( 'pointerdown', this._onDocumentPointerDown, true );
		this.unload();
		this.el.remove();

	}

}
