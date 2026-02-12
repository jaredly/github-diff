The online github code review tool is often unwieldy for large diffs (many hundreds of files)

I want you to build a little webapp that takes as its input (1) the PR URL, and (2) a local .diff file which contains a subset of the changes which I'd like to review.
It should then
- render the diff color-coded, and ideally syntax highlighted
- show current inline comments appropriately
- allow me to make new inline comments

It can use the local `gh` cli for authenticated interactions with github.

Tech choices:
- pnpm, vite, react, tailwind, daisyui