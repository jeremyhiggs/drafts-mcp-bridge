#!/usr/bin/env bash
set -euo pipefail

: "${RELEASE_TAG:?}" "${GITHUB_SHA:?}" "${GITHUB_REPOSITORY:?}"
notes="${1:?Expected the release notes file}"
test -s "$notes"

tag_ref="refs/tags/$RELEASE_TAG"
refs=$(git ls-remote --tags origin "$tag_ref" "${tag_ref}^{}")
tag_commit=$(awk '$2 ~ /\^\{\}$/ { peeled = $1 } $2 !~ /\^\{\}$/ { tag = $1 } END { print peeled ? peeled : tag }' <<<"$refs")
if [[ -z "$tag_commit" ]]; then
  git push origin "$GITHUB_SHA:$tag_ref"
elif [[ "$tag_commit" != "$GITHUB_SHA" ]]; then
  echo "Tag $RELEASE_TAG points to $tag_commit, expected $GITHUB_SHA." >&2
  exit 1
fi

release_state() {
  gh release view "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --json isDraft,isImmutable,assets \
    --jq 'if (.assets | length) > 0 then "has-assets" elif .isDraft then "draft" elif .isImmutable then "immutable" else "mutable" end'
}

if ! state=$(release_state 2>/dev/null); then
  gh release create "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" \
    --verify-tag --title "$RELEASE_TAG" --notes-file "$notes"
elif [[ "$state" == draft ]]; then
  gh release edit "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" \
    --title "$RELEASE_TAG" --notes-file "$notes" --draft=false
fi

if [[ "$(release_state)" != immutable ]]; then
  echo "Expected an immutable source release for $RELEASE_TAG with no attached assets. Check the release and repository settings." >&2
  exit 1
fi
