import { readFile, rename, writeFile } from 'node:fs/promises';

const VERSION = 2;
const LEGACY_VERSION = 1;
const MIN_EXPANDED_WIDTH = 320;

function validPosition( value ) {

	if ( ! value || typeof value !== 'object' ) return null;
	const x = Number( value.x );
	const y = Number( value.y );
	if ( ! Number.isSafeInteger( x ) || ! Number.isSafeInteger( y ) ) return null;
	return Object.freeze( { x, y } );

}

function validExpanded( value ) {

	if ( ! value || typeof value !== 'object' ) return null;
	const width = Number( value.width );
	const height = Number( value.height );
	if ( ! Number.isSafeInteger( width ) || width < MIN_EXPANDED_WIDTH ) return null;
	if ( ! Number.isSafeInteger( height ) || height <= 0 ) return null;
	return Object.freeze( { width, height } );

}

export class AnchorTvWindowStateStore {

	constructor( file ) {

		this.file = file;
		this.pending = Promise.resolve();

	}

	async load() {

		try {

			const value = JSON.parse( await readFile( this.file, 'utf8' ) );
			if ( value?.version !== VERSION && value?.version !== LEGACY_VERSION ) return null;
			const mini = validPosition( value?.mini );
			if ( ! mini ) return null;
			const expanded = value.version === VERSION ? validExpanded( value?.expanded ) : null;
			return Object.freeze( expanded ? { ...mini, ...expanded } : mini );

		} catch {

			return null;

		}

	}

	save( position ) {

		const mini = validPosition( position );
		if ( ! mini ) return Promise.resolve( false );
		const width = Number( position?.width );
		const height = Number( position?.height );
		const expanded = Number.isSafeInteger( width ) && width >= MIN_EXPANDED_WIDTH
			&& Number.isSafeInteger( height ) && height > 0
			? Object.freeze( { width, height } )
			: null;
		this.pending = this.pending
			.catch( () => {} )
			.then( async () => {

				const temporary = `${ this.file }.tmp`;
				await writeFile( temporary, JSON.stringify( {
					version: VERSION,
					mini,
					...( expanded ? { expanded } : {} ),
				}, null, 2 ), 'utf8' );
				await rename( temporary, this.file );
				return true;

			} );
		return this.pending;

	}

	async flush() {

		await this.pending.catch( () => {} );

	}

}
