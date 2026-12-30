# Working in Prism CAD

- Check the checkout, remotes and branch. Start from `origin/main`, follow
  [Contributing](CONTRIBUTING.md) and use a PR. Never land or publish without approval.
- Read the [initiative](https://github.com/prism3d-app/prism3d-architecture/issues/18)
  and owning issue. Stop on open blockers. Keep issue and Project statuses
  aligned, including parents. Track work on GitHub, not in a second backlog.
- Compare [Today and Target](https://github.com/prism3d-app/prism3d-architecture)
  and follow [ecosystem review](https://github.com/prism3d-app/prism3d-architecture/blob/main/CONTRIBUTING.md)
  for shared boundaries. No sibling checkout or live service is required.
- Run the [unit and packed consumer checks](README.md#build-and-test).
  Keep tests independent of workshop accounts, AI providers and printers.
- Before pushing, fetch `origin/main` and run
  `repowise health check origin/main...HEAD --fail-on introduced --fail-at medium`
  with Repowise 0.66.0 on the exact candidate commit. Record the version
  and result. Fix blocking findings and do not push if the check cannot run.
