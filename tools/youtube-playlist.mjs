import { createRequire } from 'node:module';

const ENDPOINT = '/api/youtube/playlist';
const YOUTUBE_PARTITION = 'persist:anchor-tv-youtube';
const PLAYLIST_ID_RE = /^[0-9A-Za-z_-]{12,128}$/;
const VIDEO_ID_RE = /^[0-9A-Za-z_-]{11}$/;
const DEFAULT_CLIENT_VERSION = '2.20241201.00.00';
const MAX_PLAYLIST_VIDEOS = 500;
const nodeRequire = createRequire( import.meta.url );

async function electronOrNodeFetch( input, init ) {

	try {

		const electron = nodeRequire( 'electron' );
		const youtubeSession = electron.session?.fromPartition?.( YOUTUBE_PARTITION );
		if ( youtubeSession?.fetch && electron.app?.isReady?.() ) return youtubeSession.fetch( input, init );
		if ( electron.net?.fetch && electron.app?.isReady?.() ) return electron.net.fetch( input, init );

	} catch {}
	return globalThis.fetch( input, init );

}

function reply( response, status, data ) {

	response.writeHead( status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
	} );
	response.end( JSON.stringify( data ) );

}

function textValue( value ) {

	if ( typeof value === 'string' ) return value.trim();
	if ( ! value || typeof value !== 'object' ) return '';
	if ( typeof value.simpleText === 'string' ) return value.simpleText.trim();
	if ( typeof value.content === 'string' ) return value.content.trim();
	if ( Array.isArray( value.runs ) ) return value.runs.map( ( run ) => String( run?.text || '' ) ).join( '' ).trim();
	return '';

}

function durationSeconds( value ) {

	const text = textValue( value );
	if ( ! text ) return 0;
	if ( /^\d+(?:\.\d+)?$/.test( text ) ) return Number( text );
	if ( ! /^\d+(?::\d+){1,2}$/.test( text ) ) return 0;
	return text.split( ':' ).map( Number ).reduce( ( total, part ) => total * 60 + part, 0 );

}

function extractJsonObject( source, startIndex ) {

	if ( source[ startIndex ] !== '{' ) return null;
	let depth = 0;
	let inString = false;
	let escaped = false;
	for ( let index = startIndex; index < source.length; index ++ ) {

		const character = source[ index ];
		if ( inString ) {

			if ( escaped ) escaped = false;
			else if ( character === '\\' ) escaped = true;
			else if ( character === '"' ) inString = false;
			continue;

		}
		if ( character === '"' ) {

			inString = true;
			continue;

		}
		if ( character === '{' ) depth ++;
		else if ( character === '}' ) {

			depth --;
			if ( depth === 0 ) {

				try {

					return JSON.parse( source.slice( startIndex, index + 1 ) );

				} catch {

					return null;

				}

			}

		}

	}
	return null;

}

export function extractYouTubeInitialData( html ) {

	if ( typeof html !== 'string' || ! html ) return null;
	const patterns = [
		/(?:var\s+)?ytInitialData\s*=\s*/g,
		/window\s*\[\s*['"]ytInitialData['"]\s*\]\s*=\s*/g,
		/["']ytInitialData["']\s*:\s*/g,
	];
	for ( const pattern of patterns ) {

		for ( const match of html.matchAll( pattern ) ) {

			const start = html.indexOf( '{', ( match.index || 0 ) + match[0].length );
			const value = start >= 0 ? extractJsonObject( html, start ) : null;
			if ( value ) return value;

		}

	}
	return null;

}

function videoTitle( renderer ) {

	return textValue( renderer?.title )
		|| textValue( renderer?.metadata?.lockupMetadataViewModel?.title )
		|| textValue( renderer?.metadata?.title )
		|| 'YouTube 视频';

}

function videoDuration( renderer ) {

	return durationSeconds( renderer?.lengthText )
		|| durationSeconds( renderer?.thumbnailOverlayTimeStatusRenderer?.text )
		|| durationSeconds( renderer?.metadata?.lockupMetadataViewModel?.metadataRows?.[ 0 ]?.metadataParts?.[ 0 ]?.text );

}

export function collectYouTubePlaylistData( root, into = { title: '', videos: [], continuationTokens: [] } ) {

	const seenObjects = new WeakSet();
	const videoIds = new Set( into.videos.map( ( video ) => video.videoId ) );
	const tokens = new Set( into.continuationTokens );
	const visit = ( value ) => {

		if ( ! value || typeof value !== 'object' ) return;
		if ( seenObjects.has( value ) ) return;
		seenObjects.add( value );
		if ( Array.isArray( value ) ) {

			for ( const item of value ) visit( item );
			return;

		}
		if ( ! into.title ) {

			into.title = textValue( value.playlistMetadataRenderer?.title )
				|| textValue( value.playlistHeaderRenderer?.title )
				|| textValue( value.microformatDataRenderer?.title );

		}
		const playlistVideo = value.playlistVideoRenderer;
		if ( playlistVideo ) {

			const videoId = String( playlistVideo.videoId || playlistVideo.navigationEndpoint?.watchEndpoint?.videoId || '' );
			if ( VIDEO_ID_RE.test( videoId ) && ! videoIds.has( videoId ) ) {

				videoIds.add( videoId );
				into.videos.push( {
					videoId,
					title: videoTitle( playlistVideo ),
					durationSeconds: videoDuration( playlistVideo ),
				} );

			}

		}
		const lockup = value.lockupViewModel;
		const lockupVideoId = String( lockup?.contentId || lockup?.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.videoId || '' );
		if ( VIDEO_ID_RE.test( lockupVideoId ) && ! videoIds.has( lockupVideoId ) ) {

			videoIds.add( lockupVideoId );
			into.videos.push( {
				videoId: lockupVideoId,
				title: videoTitle( lockup ),
				durationSeconds: videoDuration( lockup ),
			} );

		}
		const token = value.continuationCommand?.token
			|| value.continuationEndpoint?.continuationCommand?.token
			|| value.nextContinuationData?.continuation;
		if ( typeof token === 'string' && token && ! tokens.has( token ) ) {

			tokens.add( token );
			into.continuationTokens.push( token );

		}
		for ( const child of Object.values( value ) ) visit( child );

	};
	visit( root );
	return into;

}

function clientVersionFromHtml( html ) {

	return html.match( /"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/ )?.[ 1 ]
		|| html.match( /"clientVersion"\s*:\s*"([^"]+)"/ )?.[ 1 ]
		|| DEFAULT_CLIENT_VERSION;

}

function episodeNumber( title ) {

	return Number( String( title || '' ).match( /(?:\bEP|第)\s*0*(\d+)/i )?.[ 1 ] ) || null;

}

async function fetchContinuation( {
	fetchImpl,
	token,
	playlistId,
	clientVersion,
	signal,
} ) {

	const response = await fetchImpl( 'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			Origin: 'https://www.youtube.com',
			Referer: `https://www.youtube.com/playlist?list=${ encodeURIComponent( playlistId ) }`,
			'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36',
			'X-Youtube-Client-Name': '1',
			'X-Youtube-Client-Version': clientVersion,
		},
		body: JSON.stringify( {
			context: {
				client: {
					clientName: 'WEB',
					clientVersion,
					hl: 'zh-CN',
					gl: 'US',
				},
			},
			continuation: token,
		} ),
		signal,
	} );
	if ( ! response.ok ) throw new Error( `YouTube continuation ${ response.status }` );
	return response.json();

}

export async function fetchYouTubePlaylist( playlistId, {
	fetchImpl = electronOrNodeFetch,
	signal = AbortSignal.timeout( 15000 ),
} = {} ) {

	if ( ! PLAYLIST_ID_RE.test( playlistId ) ) throw new Error( '无效的 YouTube 播放列表 ID' );
	const url = new URL( 'https://www.youtube.com/playlist' );
	url.searchParams.set( 'list', playlistId );
	url.searchParams.set( 'hl', 'zh-CN' );
	url.searchParams.set( 'gl', 'US' );
	const response = await fetchImpl( url, {
		headers: {
			Accept: 'text/html,application/xhtml+xml',
			'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.7',
			Cookie: 'SOCS=CAI',
			'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36',
		},
		signal,
	} );
	if ( ! response.ok ) throw new Error( `YouTube ${ response.status }` );
	const html = await response.text();
	const initialData = extractYouTubeInitialData( html );
	if ( ! initialData ) throw new Error( 'YouTube 页面没有返回播放列表数据' );
	const collected = collectYouTubePlaylistData( initialData, {
		title: '',
		videos: [],
		continuationTokens: [],
	} );
	const usedTokens = new Set();
	const clientVersion = clientVersionFromHtml( html );
	while ( collected.continuationTokens.length && collected.videos.length < MAX_PLAYLIST_VIDEOS ) {

		const token = collected.continuationTokens.find( ( value ) => ! usedTokens.has( value ) );
		if ( ! token ) break;
		usedTokens.add( token );
		try {

			const continuation = await fetchContinuation( {
				fetchImpl,
				token,
				playlistId,
				clientVersion,
				signal,
			} );
			collectYouTubePlaylistData( continuation, collected );

		} catch {

			break;

		}

	}
	const episodeNumbers = collected.videos.map( ( video ) => episodeNumber( video.title ) );
	if ( episodeNumbers.every( ( value ) => Number.isSafeInteger( value ) && value > 0 )
		&& new Set( episodeNumbers ).size === episodeNumbers.length ) {

		collected.videos.sort( ( left, right ) => episodeNumber( left.title ) - episodeNumber( right.title ) );

	}
	collected.videos = collected.videos.slice( 0, MAX_PLAYLIST_VIDEOS );
	if ( ! collected.videos.length ) throw new Error( '播放列表中没有可播放的 YouTube 视频' );
	return {
		playlistId,
		title: collected.title || 'YouTube 播放列表',
		videos: collected.videos,
	};

}

export function createYouTubePlaylistMiddleware( {
	fetchImpl = electronOrNodeFetch,
	now = () => Date.now(),
	cacheMs = 10 * 60 * 1000,
} = {} ) {

	const cache = new Map();
	return async ( request, response, next ) => {

		let url;
		try {

			url = new URL( request.url, 'http://127.0.0.1' );

		} catch {

			next();
			return;

		}
		if ( url.pathname !== ENDPOINT ) {

			next();
			return;

		}
		if ( request.method !== 'GET' ) {

			reply( response, 405, { error: '只支持 GET' } );
			return;

		}
		const playlistId = url.searchParams.get( 'list' ) || '';
		if ( ! PLAYLIST_ID_RE.test( playlistId ) ) {

			reply( response, 400, { error: '无效的 YouTube 播放列表 ID' } );
			return;

		}
		const cached = cache.get( playlistId );
		if ( cached && cached.expiresAt > now() ) {

			reply( response, 200, cached.value );
			return;

		}
		try {

			const value = await fetchYouTubePlaylist( playlistId, { fetchImpl } );
			cache.set( playlistId, { expiresAt: now() + cacheMs, value } );
			reply( response, 200, value );

		} catch ( error ) {

			reply( response, 502, { error: `读取 YouTube 播放列表失败：${ error.message }` } );

		}

	};

}

export function youtubePlaylistPlugin( options ) {

	const middleware = createYouTubePlaylistMiddleware( options );
	const install = ( server ) => {

		server.middlewares.use( middleware );

	};
	return {
		name: 'anchor-tv-youtube-playlist',
		configureServer: install,
		configurePreviewServer: install,
	};

}
