import path from 'node:path';
import {homedir} from 'node:os';
import {createRequire} from 'node:module';
const source=path.resolve(process.env.OBSIDIAN_TOOLBOX || path.join(homedir(),'Documents/python/obsidian-toolbox'));
const {syncToolbox}=createRequire(import.meta.url)(path.join(source,'scripts/build.cjs')) as {syncToolbox:(project:string)=>void};
syncToolbox(path.resolve(import.meta.dirname,'..'));
