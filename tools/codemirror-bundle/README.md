# CodeMirror bundle

`editor/vendor/codemirror.mjs` is built from `entry.js` with the exact versions in
`package.json`. The build also writes `editor/vendor/codemirror.LICENSE` with the
license of every package in the bundle:

```sh
cd tools/codemirror-bundle
npm install
npm run build
```
