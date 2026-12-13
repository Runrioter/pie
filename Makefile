PART ?= patch

.PHONY: dev-link release

dev-link:
	@test ! -e .pi/extensions || test -L .pi/extensions || (echo ".pi/extensions exists and is not a symlink"; exit 1)
	mkdir -p .pi
	ln -sfn ../extensions .pi/extensions
	@echo "Linked .pi/extensions -> ../extensions"

release:
	@test -z "$$(git status --porcelain)" || (echo "Working tree is not clean. Commit or stash changes first."; exit 1)
	@test "$$(git branch --show-current)" = "main" || (echo "Release from the main branch."; exit 1)
	@git fetch --quiet origin main
	@test -z "$$(git rev-list HEAD..origin/main)" || (echo "Local main is behind origin/main. Pull or rebase first."; exit 1)
	@echo "Releasing $(PART) from main..."
	npm run check
	npm test
	npm run format:check
	npx commit-and-tag-version --release-as $(PART)
	git push --follow-tags
	@echo "Pushed. Watch the Publish workflow: https://github.com/Runrioter/pie/actions/workflows/publish.yml"
