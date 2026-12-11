PART ?= patch

.PHONY: release

release:
	@test -z "$$(git status --porcelain)" || (echo "Working tree is not clean. Commit or stash changes first."; exit 1)
	@test "$$(git branch --show-current)" = "main" || (echo "Release from the main branch."; exit 1)
	@git fetch --quiet origin main
	@test -z "$$(git rev-list HEAD..origin/main)" || (echo "Local main is behind origin/main. Pull or rebase first."; exit 1)
	@echo "Releasing $(PART) from main..."
	npm run check
	npm test
	npm run format:check
	npm version $(PART) -m "Release v%s"
	git push --follow-tags
	@echo "Pushed. Watch the Publish workflow: https://github.com/Runrioter/pie/actions/workflows/publish.yml"
