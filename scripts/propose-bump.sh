#!/usr/bin/env bash
# Run by .github/workflows/bump-mcp.yml on a fresh checkout of main. Needs GH_TOKEN and GITHUB_REPOSITORY.
#
# When npm has a newer scrapingrabbit-mcp, pushes one bump branch and makes sure a person hears about it: a pull
# request, or an issue that links the branch when GitHub does not let Actions open pull requests. The branch is
# recomputed from main on every run, so its plugin version is always one above main's, also after a release by hand.
set -euo pipefail
PACKAGE=scrapingrabbit-mcp
BRANCH=bump/scrapingrabbit-mcp
ISSUE_TITLE="The pinned $PACKAGE is out of date"
SITE="https://github.com/$GITHUB_REPOSITORY"
ASSIGNEE=pushkarsingh32

# Only an issue this workflow opened. Anyone can open one with the same title and edit its text later.
open_issue() {
  gh api "repos/$GITHUB_REPOSITORY/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100" |
    jq -r --arg title "$ISSUE_TITLE" '[.[] | select(.title == $title and .pull_request == null) | .number][0] // empty'
}

# The owner does not watch this repo, so only an assignment sends a notification. This is a step of its own, not
# --assignee on create, so that a failure cannot stop the pull request or issue from being opened. Every run repeats it.
assign() {
  local assigned
  assigned=$(gh api -X POST "repos/$GITHUB_REPOSITORY/issues/$1/assignees" -f "assignees[]=$ASSIGNEE" --jq '.assignees[].login' || true)
  # GitHub answers without an error, but also without the assignee, when that person cannot be assigned.
  if ! grep -qx "$ASSIGNEE" <<<"$assigned"; then echo "::warning::Could not assign #$1 to $ASSIGNEE, so nobody may be notified."; fi
}

VERSION=$(npm view "$PACKAGE" version)
# Nothing from npm is installed or run here; these steps only read package metadata.
node scripts/bump-mcp.mjs "$VERSION"
if git diff --quiet; then
  ISSUE=$(open_issue)
  if [ -n "$ISSUE" ]; then gh issue close "$ISSUE" --comment "main now pins the newest version."; fi
  exit 0
fi
node scripts/check-provenance.mjs "$VERSION"
node --test scripts/bump-mcp.test.mjs

TITLE="Pin $PACKAGE $VERSION"
BODY="npm has $PACKAGE $VERSION. This moves the pin in \`.claude-plugin/plugin.json\` and \`mcp.json\` and raises the plugin version, so installed plugins pick it up. Changes: https://github.com/scrapingrabbit/scrapingrabbit-mcp/commits/v$VERSION"
MAIN=$(git rev-parse HEAD)
git config user.name "release-bot"
git config user.email "release-bot@users.noreply.github.com"
git switch -q -c "$BRANCH"
git commit -qam "$TITLE"
# Same content on the same main: leave the branch alone, so a pull request does not get a new commit every day.
if git fetch -q --depth=2 origin "refs/heads/$BRANCH" 2>/dev/null &&
  [ "$(git rev-parse 'FETCH_HEAD^{tree}')" = "$(git rev-parse 'HEAD^{tree}')" ] &&
  [ "$(git rev-parse -q --verify 'FETCH_HEAD^' || true)" = "$MAIN" ]; then
  echo "$BRANCH is already up to date."
else
  git push -q --force origin "$BRANCH"
  echo "Pushed $BRANCH."
fi

# --head also matches a branch of that name in a fork, so keep only pull requests from this repo.
PR=$(gh pr list --head "$BRANCH" --base main --state open --json number,isCrossRepository --jq '[.[] | select(.isCrossRepository | not) | .number][0] // empty')
if [ -n "$PR" ]; then
  gh api -X PATCH "repos/$GITHUB_REPOSITORY/pulls/$PR" -f title="$TITLE" -f body="$BODY" --jq .html_url
  assign "$PR"
elif ! OUT=$(gh pr create --head "$BRANCH" --base main --title "$TITLE" --body "$BODY" 2>&1); then
  echo "$OUT"
  # The repo or organisation setting is off. Any other error is a real failure.
  if ! grep -qi "not permitted to create or approve pull requests" <<<"$OUT"; then exit 1; fi
  TEXT="npm has $PACKAGE $VERSION and the plugin still pins an older one. The change is ready on a branch, but GitHub Actions may not open pull requests here.

**[Open the pull request]($SITE/compare/main...$BRANCH?expand=1)** and merge it. This issue closes itself after that."
  ISSUE=$(open_issue)
  if [ -n "$ISSUE" ]; then
    gh api -X PATCH "repos/$GITHUB_REPOSITORY/issues/$ISSUE" -f body="$TEXT" --jq .html_url
  else
    ISSUE=$(gh issue create --title "$ISSUE_TITLE" --body "$TEXT" | grep -oE '[0-9]+$')
  fi
  assign "$ISSUE"
  echo "::warning::$PACKAGE $VERSION is not pinned yet. Actions may not open the pull request, so a person has to: $SITE/issues/$ISSUE"
else
  echo "$OUT"
  assign "$(grep -oE '[0-9]+$' <<<"$OUT" | tail -n 1)"
fi
