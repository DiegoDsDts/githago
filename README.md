# Githago

Githago is a browser app for personal notes stored as UTF-8 text in a GitHub repository you own. Notes live at the root, and tags give each note any number of independent meanings. Boolean queries can turn a selection of notes into one virtual document.

The frontend runs on GitHub Pages. The browser reads and writes your notebook through GitHub's REST API. GitHub handles access, persistence, and version history. A notebook remains readable in any text editor.

## Connect a notebook

1. [Create a GitHub repository](https://github.com/new) and leave it empty. Skip the README, license, and `.gitignore`. Choose private visibility for personal notes. You can also connect an existing Githago notebook.
2. Enter the notebook URL in Githago and continue to Authorization. Select **Create a fine-grained token** to open GitHub's token form with the repository owner and Contents permission prefilled where GitHub supports it.
3. On GitHub, set **Repository access** to **Only select repositories** and select only your notebook. Set **Contents** to **Read and write**. GitHub adds **Metadata** read-only automatically. Choose an expiration date. Paste the token into Githago and connect.
4. Confirm initialization when prompted. Githago creates the marker and tag definitions on the default branch. For existing notebooks, it loads the notes immediately.

To browse an existing public notebook without a token, select **Open public read-only**. Filtering, search, tag definitions, and the aggregate view work in this mode. On another device, connect to the same notebook with the same or a separately issued token. Use **Settings** to replace a token or disconnect.

## Use the notebook

- **New note** opens a plain-text editor. Save explicitly to create a Git commit. The first line is used as the display label when available. Subsequent edits leave the filename stable.
- **Tag definitions** stores the meaning of each tag. Create a tag here, then assign it in the note editor. Remove a tag from every note before renaming or deleting it.
- **Search notes** finds text in note bodies and filenames. Combine it with visual tag selection or an advanced expression. Choose **All tags** for AND or **Any tag** for OR.
- **Aggregate** concatenates the same ordered notes as **Notes**, using two newlines, three hyphens, and two newlines between each body. Copy the result from that view. The document is generated in memory.
- **Refresh** checks for a new default-branch revision. If GitHub rejects a stale save, refresh from the editor, compare the remote version with the retained draft, then decide how to proceed.

### Boolean query syntax

| Expression | Matches |
| --- | --- |
| `ideas` | Notes with the `ideas` tag |
| `ideas AND "by me"` | Notes with both tags |
| `ideas OR reading AND NOT "by me"` | Notes with `ideas`, or with `reading` without `by me` |
| `(ideas OR reading) AND NOT "by me"` | Notes with either tag, excluding notes with `by me` |

Operators are case-insensitive. Precedence is `NOT`, then `AND`, then `OR`. Tag names are case-sensitive. Quote names containing whitespace, parentheses, or operator words. Within quotes, use `\"` for a literal quote and `\\` for a literal backslash. An empty expression matches all notes.

## Notebook format, version 1

A notebook contains regular files in the repository root. The supported files are these two UTF-8 JSON files and UTF-8 note files with the extension `.txt`. Subdirectories, symlinks, submodules, and unrelated files make the repository incompatible.

**`.githago.json`**

```json
{
  "version": 1
}
```

**`tags.json`**

```json
{
  "by me": "Notes I wrote myself.",
  "ideas": "Ideas worth exploring."
}
```

Tag definitions form a JSON object of unique names and string descriptions. Tag names may contain internal spaces. Commas, control characters, and leading or trailing whitespace are invalid. Names are matched exactly. If an external edit leaves a referenced tag undefined, Githago displays the tag and allows you to add its definition.

**`a-quiet-morning.txt`**

```text
Tags: by me, ideas

Leave enough space in the day for a quiet morning.
```

The first line starts with `Tags:`. Its value is a comma-separated list of unique tag names or is empty. A blank line follows. Everything after that blank line is the body, including its whitespace, Unicode characters, and line endings. The parser accepts LF and CRLF in the header. New files use LF in the header. An empty body is valid. Basenames may contain Unicode but must end in lowercase `.txt` and cannot contain slashes, backslashes, or control characters.

A valid marker by itself is the recoverable intermediate state of setup. Githago can add the missing `tags.json` after confirmation. Incompatible data is reported and left intact.

## Architecture and synchronization

Svelte, TypeScript, Vite, native CSS, and browser Fetch are the runtime stack. The frontend repository holds the app. Each independent notebook repository holds its owner's data and is authoritative.

- Opening or refreshing resolves the default branch to a commit SHA, reads that commit's tree, and loads required blobs with at most four simultaneous requests. The browser retains the parsed files and blob SHAs in memory. An unchanged commit skips tree and blob downloads. Updated snapshots reuse unchanged blobs.
- Browsing, searching, sorting, reading tag definitions, and aggregating use the in-memory snapshot. Refresh is manual.
- Explicit saves and deletes use the Contents API. An update or deletion includes the original blob SHA. A create omits it so GitHub rejects an existing path. The UI serializes writes and changes local data only after a confirmed response. The next refresh reconciles any changes other devices made.
- Before renaming or deleting a tag or assigning a new one, Githago checks the current remote notebook. The Contents API guards changes to individual files. A simultaneous write from another device can still affect cross-file tag references, since the API does not offer a transaction across a note and `tags.json`.
- The app uses Git Trees and Blobs for snapshots. This avoids cross-origin archive redirects and ZIP parsing, and preserves blob IDs for writes. Bootstrap, writes, and error paths are exercised with simulated GitHub responses. Live private-repository and ZIP behavior require their own verification.

Official references: [Contents](https://docs.github.com/en/rest/repos/contents), [Trees](https://docs.github.com/en/rest/git/trees), [Blobs](https://docs.github.com/en/rest/git/blobs), [References](https://docs.github.com/en/rest/git/refs), and [Fine-grained PATs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens).

## Security and privacy

Notebook data is rendered as text and requests go directly to `api.github.com`. The application has no analytics and loads all assets from its own origin. A Content Security Policy restricts scripts and styles to the application origin and API connections to GitHub.

The default token lifetime is the current page session. The repository URL is remembered, and reloading an authenticated connection asks for the token again unless you opted to keep it on the device. Remembering the token uses local storage. Other apps on the same origin can access that storage, including GitHub Pages projects at other paths under the same `owner.github.io` origin. Use a trusted origin and device for persistent tokens. Disconnect removes local connection settings, credentials, and the in-memory notebook. It leaves the GitHub token itself active until it expires or you revoke it on GitHub.

Public notebooks are readable by anyone. A Git deletion removes a note from the current tree. Earlier commits may still contain the data.

## Develop and test

Use Node.js 24.

```sh
npm ci
npm run dev
npm run check
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

The browser tests serve the production build at a project subpath and run it in desktop and mobile Chromium with a simulated GitHub API. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` if using a compatible, locally installed Chromium. Use `npm run preview` to inspect the production build locally.

## Deploy to GitHub Pages

The bundled workflow checks types, runs unit and browser tests, and builds the static site. Deployments run from `main` of a **public** frontend repository. GitHub Free supports Pages for public repositories, and the workflow intentionally waits for the repository owner to change visibility.

1. When you are ready to publish, change the frontend repository visibility to public.
2. In **Settings → Pages**, choose **GitHub Actions** as the build and deployment source.
3. Run **CI and GitHub Pages** from the Actions tab on `main`, or push a new commit to `main`. The `github-pages` deployment shows the actual site URL.

Vite uses relative asset URLs so the same build works under a Pages project subpath or at the root of a custom domain. [GitHub Pages availability and setup](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site)

## License

[MIT](LICENSE).
