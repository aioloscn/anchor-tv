import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const DISPATCH_TIMEOUT_MS = 2500;

export class AnchorTvAdapterHost {

	constructor( { adapterRoot, settingsFile, log = console } ) {

		this.adapterRoot = adapterRoot;
		this.settingsFile = settingsFile;
		this.log = log;
		this.adapters = new Map();
		this.enabled = new Map();

	}

	async load() {

		let files = [];
		try {

			files = ( await readdir( this.adapterRoot, { withFileTypes: true } ) )
				.filter( entry => entry.isFile() && entry.name.endsWith( '.mjs' ) )
				.map( entry => entry.name )
				.sort();

		} catch ( error ) {

			if ( error.code !== 'ENOENT' ) this.log.warn?.( 'Anchor TV adapter directory unavailable', error );
			return this.list();

		}
		const settings = await this._readSettings();
		for ( const file of files ) {

			const path = join( this.adapterRoot, file );
			try {

				const module = await import( pathToFileURL( path ).href );
				const adapter = module.default;
				if ( ! adapter || typeof adapter.id !== 'string' || ! adapter.id.trim()
					|| typeof adapter.onFullscreenChanged !== 'function' ) {

					throw new Error( `Invalid adapter module: ${ basename( file ) }` );

				}
				if ( this.adapters.has( adapter.id ) ) throw new Error( `Duplicate adapter: ${ adapter.id }` );
				const saved = settings.enabled?.[ adapter.id ];
				const enabled = typeof saved === 'boolean' ? saved : Boolean( adapter.defaultEnabled );
				this.adapters.set( adapter.id, {
					...adapter,
					displayName: typeof adapter.displayName === 'string' && adapter.displayName.trim()
						? adapter.displayName.trim() : adapter.id,
					status: enabled ? 'ready' : 'disabled',
					lastError: '',
				} );
				this.enabled.set( adapter.id, enabled );

			} catch ( error ) {

				this.log.warn?.( `Anchor TV adapter skipped (${ file }): ${ error.message }` );

			}

		}
		await this._writeSettings();
		return this.list();

	}

	list() {

		return [ ...this.adapters.values() ].map( adapter => ( {
			id: adapter.id,
			displayName: adapter.displayName,
			enabled: Boolean( this.enabled.get( adapter.id ) ),
			status: adapter.status,
			lastError: adapter.lastError,
		} ) );

	}

	async setEnabled( id, enabled ) {

		if ( ! this.adapters.has( id ) ) throw new Error( `Unknown adapter: ${ id }` );
		this.enabled.set( id, Boolean( enabled ) );
		const adapter = this.adapters.get( id );
		adapter.status = enabled ? 'ready' : 'disabled';
		adapter.lastError = '';
		await this._writeSettings();
		return this.list();

	}

	async dispatchFullscreen( active ) {

		const event = Object.freeze( {
			eventId: `${ Date.now() }-${ Math.random().toString( 36 ).slice( 2, 10 ) }`,
			active: Boolean( active ),
			occurredAtMs: Date.now(),
		} );
		await Promise.all( [ ...this.adapters.values() ].map( adapter => this._dispatchOne( adapter, event ) ) );
		return event;

	}

	async _dispatchOne( adapter, event ) {

		if ( ! this.enabled.get( adapter.id ) ) {
			adapter.status = 'disabled';
			return;
		}
		let timer = null;
		try {

			await Promise.race( [
				Promise.resolve().then( () => adapter.onFullscreenChanged( event ) ),
				new Promise( ( _resolve, reject ) => {

					timer = setTimeout( () => reject( new Error( 'adapter timeout' ) ), DISPATCH_TIMEOUT_MS );

				} ),
			] );
			adapter.status = 'ready';
			adapter.lastError = '';

		} catch ( error ) {

			adapter.status = 'unavailable';
			adapter.lastError = String( error?.message || error ).slice( 0, 240 );
			this.log.warn?.( `Anchor TV adapter ${ adapter.id } unavailable: ${ adapter.lastError }` );

		} finally {

			if ( timer ) clearTimeout( timer );

		}

	}

	async _readSettings() {

		try {

			const value = JSON.parse( await readFile( this.settingsFile, 'utf8' ) );
			return value && typeof value === 'object' ? value : {};

		} catch {

			return {};

		}

	}

	async _writeSettings() {

		const enabled = {};
		for ( const id of this.adapters.keys() ) enabled[ id ] = Boolean( this.enabled.get( id ) );
		const temporary = `${ this.settingsFile }.tmp`;
		await writeFile( temporary, JSON.stringify( { version: 1, enabled }, null, 2 ), 'utf8' );
		await rename( temporary, this.settingsFile );

	}

}
