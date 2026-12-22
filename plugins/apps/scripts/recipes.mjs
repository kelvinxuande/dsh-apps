// Writes the recipes into guides/recipes.md from src/recipes.ts, between its two markers, so the
// guide shows the source test/recipes.test.mjs runs. Run it with `npm run recipes` after changing one.
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { RECIPES, recipeMarkdown } from '../lib/recipes.js'

const guide = fileURLToPath(new URL('../playbook/apps-playbook/guides/recipes.md', import.meta.url))
const START = '<!-- recipes: written from src/recipes.ts by `npm run recipes`; edit them there -->'
const END = '<!-- end of recipes -->'
const text = await readFile(guide, 'utf8')
const [before, rest] = text.split(START)
if (rest === undefined || !rest.includes(END)) throw new Error(`${guide} has lost its markers: ${START} … ${END}`)
await writeFile(guide, `${before}${START}\n\n${RECIPES.map(recipeMarkdown).join('\n\n')}\n\n${END}${rest.split(END)[1]}`)
console.log(`wrote ${RECIPES.length} recipes into ${guide}`)
