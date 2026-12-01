// Electron's fs treats every *.asar file as a folder ("Invalid package ..."). The user's folders can hold one (any
// built Electron app), so shell code that walks, copies, applies or deletes in them or their copies uses original-fs,
// Electron's unpatched fs. Outside Electron (tests) it is plain fs.
import * as nodeFs from 'fs'
import { createRequire } from 'module'

export const rawFs: typeof nodeFs = process.versions.electron ? createRequire(__filename)('original-fs') : nodeFs
