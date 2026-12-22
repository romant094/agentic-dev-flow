// The ADF user guide as a Starlight site. The pages and the sidebar come from docs/guide/
// through scripts/sync-guide.mjs, which `npm run dev` and `npm run build` run first.
import { readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

const sidebar = JSON.parse(readFileSync(new URL('./src/sidebar.json', import.meta.url), 'utf8'));

export default defineConfig({
	site: 'https://romant094.github.io',
	base: '/agentic-dev-flow',
	integrations: [
		starlight({
			title: 'ADF',
			description: 'Agentic Dev Flow: a spec-driven change workflow for Claude Code and Codex.',
			social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/romant094/agentic-dev-flow' }],
			sidebar,
			components: {
				SiteTitle: './src/components/SiteTitle.astro',
				SocialIcons: './src/components/SocialIcons.astro',
			},
		}),
	],
});
