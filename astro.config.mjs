import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { persistLocalRegistry, resolveLocalApiRequest, rewriteLocalSkillsDetailUrl, rewriteLocalCategoryDetailUrl } from './src/lib/local-skills-api.mjs';

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 10 * 1024 * 1024) {
        reject(new Error('Request body exceeds the 10 MB local limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Request body must be valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function localSkillsApi() {
  return {
    name: 'local-skills-api',
    apply: 'serve',
    configureServer(server) {
      const configuredPath = process.env.LOCAL_SKILLS_DATA_PATH;
      const dataPath = configuredPath
        ? (isAbsolute(configuredPath) ? configuredPath : resolve(process.cwd(), configuredPath))
        : fileURLToPath(new URL('./local_skills_datasource/skills_all.json', import.meta.url));
      const registry = JSON.parse(readFileSync(dataPath, 'utf8'));

      server.middlewares.use(async (req, res, next) => {
        try {
          const rewrittenUrl = rewriteLocalSkillsDetailUrl(req.url ?? '/') ?? rewriteLocalCategoryDetailUrl(req.url ?? '/');
          if (rewrittenUrl) {
            req.url = rewrittenUrl;
            return next();
          }

          let body = null;
          if (req.method === 'POST' || req.method === 'PUT') {
            try {
              body = await readRequestBody(req);
            } catch (error) {
              res.statusCode = error.message.includes('10 MB') ? 413 : 400;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              return res.end(JSON.stringify({ error: error.message }));
            }
          }

          const result = resolveLocalApiRequest(req.url ?? '/', registry, req.method, body);
          if (!result) return next();

          if (result.updatedSkills) {
            const updatedRegistry = { ...registry, skills: result.updatedSkills };
            try {
              await persistLocalRegistry(dataPath, updatedRegistry);
            } catch (error) {
              console.error('Local skills JSON write failed', error);
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              return res.end(JSON.stringify({ error: 'Could not save local skills data' }));
            }
            registry.skills = result.updatedSkills;
          }

          res.statusCode = result.status;
          if (result.body === null) return res.end();
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify(result.body));
        } catch (error) {
          next(error);
        }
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
