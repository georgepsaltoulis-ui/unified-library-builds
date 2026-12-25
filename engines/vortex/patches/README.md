# Patches to Vortex's source

None yet. The engine (`../engine/`) reads Vortex's game extensions
(`extensions/games/*`) and `installer_fomod_shared/utils/gameSupport.ts` from a Vortex checkout
at build time and swaps the few Vortex internals they import for our own small stand-ins
(`engine/src/shims/`), so no upstream file needs changing. If one ever does, put the
`git diff` here as `NNNN-name.patch` and apply it before `engine/build.mjs`. Everything in this module is GPL-3.0.
