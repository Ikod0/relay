import {defineConfig} from 'vite';
import {readFileSync} from 'node:fs';
const {version}=JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8'));
const build=process.env.GITHUB_RUN_NUMBER||'local';
export default defineConfig({
  base:'./',worker:{format:'es'},build:{target:'es2022'},
  define:{__RELAY_BUILD__:JSON.stringify(version+' · '+build)}
});
