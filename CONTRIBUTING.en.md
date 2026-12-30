# Contributing to NCurator

[简体中文](./CONTRIBUTING.md) · **English**

## Discussion and feedback

Report bugs, propose features, or ask questions through [Issues](https://github.com/Yoan98/CubeBun/issues). Community and contact information is maintained in the [README](./README.en.md#get-involved).

Search existing issues first, then choose the matching template in the [issue chooser](https://github.com/Yoan98/CubeBun/issues/new/choose) when possible:

| English template  | Label         | Purpose                                  |
| ----------------- | ------------- | ---------------------------------------- |
| `Bug report`      | `bug`         | Bugs and unexpected behavior             |
| `Feature request` | `enhancement` | New features, requests, and improvements |
| `Question`        | `question`    | Usage questions and discussion           |

Template names, descriptions, and field prompts are in English. You may write your responses in Chinese or English. Templates add the corresponding English label automatically. You can also choose `Blank issue`; a maintainer will add the appropriate label.

Include the app version, operating system, model provider, reproduction steps, and expected and actual behavior. Remove API keys, personal material, and other sensitive information from screenshots and logs. Discuss larger features or architecture changes in an Issue first.

## Development and validation

Follow the collaboration and documentation rules in [AGENTS.md](./AGENTS.md). See the [architecture documentation](./doc/architecture.md) for the system design. These engineering documents are currently in Chinese.

Use Node.js 22 with Node-API 10, pnpm 9.12.2, and Python 3.12. Install macOS Command Line Tools or Windows C++ Build Tools if native modules require compilation. The first launch needs a network connection to prepare native modules, the computer use helper, and the web crawling sidecar. The helper requires Swift 6 and the macOS SDK on Apple silicon, or Git and the .NET 10 SDK on Windows x64. Subsequent launches reuse the cached development helper. See the [build guide](./doc/deploy/design.md) for details. For desktop UI work, start with `pnpm dev:no-sidecar` if the sidecar is unnecessary.

After cloning your fork, install dependencies, prepare `.env` and the selected environment's key using the [example environment file](./.env-example), then start the app:

```bash
pnpm install --frozen-lockfile
pnpm dev
```

| Command                          | Purpose                                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| `pnpm run dev`                   | Start the desktop app from source with production services |
| `pnpm run dev:test`              | Start the desktop app from source with local test services |
| `pnpm dev:no-sidecar`            | Start desktop development without preparing the web crawling sidecar               |
| `pnpm build:computer-use` | Build the native desktop control component separately |
| `pnpm check:docs` / `pnpm check:tests`                | Check local documentation links, script names and test registration |
| `pnpm typecheck`                 | Check Main and Renderer types                                                      |
| `pnpm lint`                      | Run ESLint                                                                         |
| `pnpm test -- --unit [category]` | Run all Units or Unit categories                                                   |
| `pnpm test -- --prd <id>` / `--evals <id>` / `--case <id>` | Run tests for a requirement, evaluation id or case                     |
| `pnpm build:unpack`              | Build and audit the unpacked app for the current platform                          |
| `pnpm build:win`                 | Build a Windows x64 installer on Windows                                           |
| `pnpm build:mac:arm64`           | Build a macOS arm64 installer on an Apple silicon Mac                              |

Run checks appropriate to the change and record the commands and results in the PR. The [testing documentation](./doc/test.md) defines test layers, filters, and real E2E requirements. Confirm the category of new test files with a maintainer first. Update relevant product requirements and product E2E when changing product behavior, and the matching research document when an evaluation is needed. Configure your own local credentials for tests that require live model calls.

**Before opening a PR, you must run the app yourself and personally try out and test any feature you added or changed.** Record the steps and results in the PR.

Keep `.env-example` free of real credentials. The root `.env` holds credentials and synchronized local addresses. Missing configuration stops startup without falling back. Set `NCURATOR_LOCAL_APP_SECRET_DESKTOP` for local development or `NCURATOR_APP_SECRET_DESKTOP` for production. Run the sync command in the example when setting up or rebuilding the local service, then restart the desktop and website separately. Do not commit real credentials, signing certificates, user databases, or test logs. Local development requires neither production credentials nor COS / R2 upload access. Installed packages always use production. See the [release guide](./doc/deploy/release.md) for official publishing.

## Opening a Pull Request

```mermaid
flowchart TB
    subgraph contributor["Contributor"]
        direction LR
        A["1. Fork the repo<br/>Sync main"] --- B["2. Branch from main<br/>feat/xxx or bugfix/xxx"]
        B --- C["3. Develop and test<br/>Squash into one commit"]
        C --- D["4. Open a PR to dev"]
    end
    subgraph maintainer["Maintainer"]
        direction LR
        E["5. Review and<br/>merge into dev"] --- F["6. Test on dev"]
        F --- G["7. Cherry-pick to main<br/>after tests pass"]
    end
    contributor --- maintainer
```

1. Fork this repository and clone your fork locally.
2. Before starting each change, open your fork on GitHub, select `main`, and click `Sync fork → Update branch` to sync the original repository's latest `main`.
3. Update your local `main` and create a working branch from the latest `main`: use `feat/xxx` for new features and `bugfix/xxx` for bug fixes.
4. Keep each PR focused on one change, run the relevant checks, and update related documentation. Use `git commit --signoff` and retain the `Signed-off-by` confirmation. Use commit messages such as `feat: ...`, `fix: ...`, or `docs: ...`. Aim to squash your changes into one commit before opening the PR to make review and cherry-picking easier.
5. Push your working branch to your fork and open a PR targeting **`dev` in `Yoan98/CubeBun`**. Complete the PR template with related issues, the problem, resulting behavior, validation commands and results, and known limitations. Add screenshots for UI changes.
6. A maintainer reviews the code, and you address the feedback. You may add commits during review. Keep the final change as one complete commit when merging into `dev`, preserving authorship and `Signed-off-by` confirmations.
7. The maintainer runs project checks and tests on `dev`, then cherry-picks the validated commit to `main`.

After cloning your fork, start each new feature branch with:

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/xxx
```

For a bug fix, replace `feat/xxx` with `bugfix/xxx`. Here, `origin` is your fork. Sync your fork on GitHub as described above before updating your local `main`. See GitHub's [fork syncing guide](https://docs.github.com/en/pull-requests/how-tos/work-with-forks/syncing-a-fork).

Identify the sources and licenses of third-party code, dependencies, images, and other assets.

## Contribution licensing

Read the project's [AGPL-3.0-only license](./LICENSE) before contributing. By submitting a contribution, you confirm that you are authorized to provide it and agree to license it under the same terms. Contributors retain their copyrights. Use commit signoff to record this confirmation.

Obtain any necessary employer or other rights-holder authorization first. Third-party material retains its original license.
