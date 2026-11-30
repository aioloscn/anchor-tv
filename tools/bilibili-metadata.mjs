const ENDPOINT = '/api/bilibili/parts';
const BVID_RE = /^BV[0-9A-Za-z]{6,32}$/;

function reply( response, status, data ) {

	response.writeHead( status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
	} );
	response.end( JSON.stringify( data ) );

}

export function createBilibiliMetadataMiddleware( {
	fetchImpl = globalThis.fetch,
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
		const bvid = url.searchParams.get( 'bvid' ) || '';
		if ( ! BVID_RE.test( bvid ) ) {

			reply( response, 400, { error: '无效的 BV 号' } );
			return;

		}
		const cached = cache.get( bvid );
		if ( cached && cached.expiresAt > now() ) {

			reply( response, 200, cached.value );
			return;

		}
		try {

			const upstream = await fetchImpl( `https://api.bilibili.com/x/player/pagelist?bvid=${ encodeURIComponent( bvid ) }`, {
				headers: {
					Accept: 'application/json',
					Referer: 'https://www.bilibili.com/',
					'User-Agent': 'AnchorTV/1.0',
				},
				signal: AbortSignal.timeout( 8000 ),
			} );
			if ( ! upstream.ok ) throw new Error( `Bilibili API ${ upstream.status }` );
			const body = await upstream.json();
			if ( body?.code !== 0 || ! Array.isArray( body.data ) ) throw new Error( body?.message || 'Bilibili API returned no parts' );
			const pages = body.data.map( ( part ) => ( {
				page: Number( part.page ),
				title: String( part.part || '' ).trim() || `第 ${ Number( part.page ) } P`,
				durationSeconds: Number( part.duration ) || 0,
				cid: Number( part.cid ) || null,
			} ) ).filter( ( part ) => Number.isSafeInteger( part.page ) && part.page > 0 );
			if ( ! pages.length ) throw new Error( 'Bilibili API returned an empty part list' );
			const value = { bvid, pages };
			cache.set( bvid, { expiresAt: now() + cacheMs, value } );
			reply( response, 200, value );

		} catch ( error ) {

			reply( response, 502, { error: `读取 B站分 P 失败：${ error.message }` } );

		}

	};

}

export function bilibiliMetadataPlugin( options ) {

	const middleware = createBilibiliMetadataMiddleware( options );
	const install = ( server ) => {

		server.middlewares.use( middleware );

	};
	return {
		name: 'tidewater-bilibili-metadata',
		configureServer: install,
		configurePreviewServer: install,
	};

}
