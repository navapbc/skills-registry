import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { resolveLocalApiRequest, rewriteLocalSkillsDetailUrl } from './src/lib/local-skills-api.mjs';

function localSkillsApi() {
  return {
    name: 'local-skills-api',
    apply: 'serve',
    configureServer(server) {
      const registry = JSON.parse(readFileSync(
        new URL('./local_skills_datasource/skills_all.json', import.meta.url), // I hand rolled this datasource from the json payload I saw coming into skills page on nava hub.
        'utf8',
      ));

      server.middlewares.use((req, res, next) => {
        const rewrittenUrl = rewriteLocalSkillsDetailUrl(req.url ?? '/');
        if (rewrittenUrl) {
          req.url = rewrittenUrl;
          return next();
        }

        const result = resolveLocalApiRequest(req.url ?? '/', registry.skills ?? [], req.method);
        if (!result) return next();

        res.statusCode = result.status;
        if (result.body === null) return res.end();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(result.body));
      });
    },
  };
}

export default defineConfig({
  vite: {
    plugins: [tailwindcss(), localSkillsApi()],
  },
  output: 'static',
  build: {
    assets: '_astro',
  },
  trailingSlash: 'never',
});
