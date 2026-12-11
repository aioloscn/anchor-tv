import { defineConfig } from 'vite';
import { anchorTvLocalMediaPlugin } from './tools/anchor-tv-local-media.mjs';
import { bilibiliConfigPlugin } from './tools/bilibili-config.mjs';
import { bilibiliMetadataPlugin } from './tools/bilibili-metadata.mjs';

export default defineConfig( {
	plugins: [
		bilibiliMetadataPlugin(),
		anchorTvLocalMediaPlugin(),
		bilibiliConfigPlugin(),
	],
	optimizeDeps: { noDiscovery: true, entries: [] },
	css: { postcss: { plugins: [] } },
	preview: { host: '127.0.0.1' },
	server: {
		host: '127.0.0.1',
		port: 5192,
		strictPort: true,
		hmr: false,
		watch: { ignored: [ '**/dist/**', '**/docs/**', '**/config/bilibili-videos.json' ] },
		fs: { deny: [ '**/.git/**', '**/config/bilibili-videos.json', '.env', '.env.*', '*.{crt,pem}' ] },
	},
	base: './',
	build: {
		target: 'esnext',
		chunkSizeWarningLimit: 1000,
		rollupOptions: {
			input: {
				anchorTv: 'anchor-tv/index.html',
				anchorTvLocal: 'anchor-tv/local-player.html',
			},
		},
	},
} );
