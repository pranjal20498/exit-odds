#!/usr/bin/env bash
set -euo pipefail

: "${AWS_REGION:?Set AWS_REGION}"
: "${AWS_ARTIFACT_BUCKET:?Set AWS_ARTIFACT_BUCKET}"
: "${AWS_CLOUDFORMATION_ROLE_ARN:?Set AWS_CLOUDFORMATION_ROLE_ARN}"
: "${EXIT_ODDS_FRONTEND_ORIGIN:?Set EXIT_ODDS_FRONTEND_ORIGIN}"
orders_enabled="${EXIT_ODDS_ORDERS_ENABLED:-false}"
native_origin="${EXIT_ODDS_NATIVE_ORIGIN:-}"
if [[ "$orders_enabled" == true ]]; then
  : "${EXIT_ODDS_RPC_SECRET_NAME:?Set EXIT_ODDS_RPC_SECRET_NAME}"
  : "${EXIT_ODDS_PROGRAM:?Set EXIT_ODDS_PROGRAM}"
  : "${EXIT_ODDS_SOL_MARKET:?Set EXIT_ODDS_SOL_MARKET}"
  : "${EXIT_ODDS_USDC_MINT:?Set EXIT_ODDS_USDC_MINT}"
fi
if [[ -n "$native_origin" ]]; then
  [[ "$native_origin" =~ ^https://[a-zA-Z0-9.-]+$ ]]
  curl --fail --silent --show-error --retry 4 --max-time 20 "$native_origin/v1/config" >/dev/null
fi

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
release_commit="${RELEASE_COMMIT:-$(git -C "$repo_root" rev-parse HEAD)}"
[[ "$release_commit" =~ ^[a-f0-9]{40}$ ]]
stack_name="${AWS_SERVICE_STACK:-exit-odds-testnet}"
artifact_key="artifacts/$release_commit.zip"
work_dir="$(mktemp -d)"
trap 'rm -rf -- "$work_dir"' EXIT

cp "$repo_root"/backend/api/package{,-lock}.json "$work_dir/"
cp -R "$repo_root/backend/api/src" "$work_dir/"
printf '%s' "$release_commit" > "$work_dir/release-id"
(
  cd "$work_dir"
  npm ci --omit=dev
  zip -qr release.zip package.json src node_modules release-id
)
aws s3 cp --only-show-errors "$work_dir/release.zip" "s3://$AWS_ARTIFACT_BUCKET/$artifact_key"
if [[ -n "${AWS_NATIVE_INSTANCE_ID:-}" ]]; then
  [[ -n "$native_origin" && "$AWS_NATIVE_INSTANCE_ID" =~ ^mi-[a-f0-9]+$ ]]
  aws ssm send-command --region "$AWS_REGION" --instance-ids "$AWS_NATIVE_INSTANCE_ID" \
    --document-name ExitOdds-InstallHttpRelease --document-version '$LATEST' \
    --parameters "Release=$release_commit" --timeout-seconds 180 >/dev/null
  deployed=''
  for attempt in {1..30}; do
    deployed="$(curl --silent --fail --max-time 4 --dump-header - --output /dev/null "$native_origin/healthz" \
      | awk 'tolower($1) == "x-exit-odds-release:" { sub(/\r$/, "", $2); print $2 }')" || true
    [[ "$deployed" == "$release_commit" ]] && break
    sleep 4
  done
  if [[ "$deployed" != "$release_commit" ]]; then
    printf 'The native host did not activate the verified HTTP release.\n' >&2
    exit 1
  fi
fi
aws cloudformation deploy \
  --region "$AWS_REGION" \
  --template-file "$repo_root/backend/infra/service.yaml" \
  --stack-name "$stack_name" \
  --role-arn "$AWS_CLOUDFORMATION_ROLE_ARN" \
  --capabilities CAPABILITY_NAMED_IAM CAPABILITY_AUTO_EXPAND \
  --no-fail-on-empty-changeset \
  --parameter-overrides \
    "ArtifactBucket=$AWS_ARTIFACT_BUCKET" "ArtifactKey=$artifact_key" "ReleaseId=$release_commit" \
    "FrontendOrigin=$EXIT_ODDS_FRONTEND_ORIGIN" "NativeOrigin=$native_origin" \
    "OrdersEnabled=$orders_enabled" "RpcSecretName=${EXIT_ODDS_RPC_SECRET_NAME:-}" \
    "SolanaChain=${EXIT_ODDS_CHAIN:-devnet}" "PhoenixDeployment=${EXIT_ODDS_PHOENIX:-production}" \
    "ExitOddsProgram=${EXIT_ODDS_PROGRAM:-}" "SolMarket=${EXIT_ODDS_SOL_MARKET:-}" "UsdcMint=${EXIT_ODDS_USDC_MINT:-}"

api_url="$(aws cloudformation describe-stacks --region "$AWS_REGION" --stack-name "$stack_name" --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue | [0]" --output text)"
curl --fail --silent --show-error --retry 4 --max-time 20 "$api_url/healthz"
if [[ -n "$native_origin" || "$orders_enabled" == true ]]; then
  curl --fail --silent --show-error --retry 4 --max-time 20 "$api_url/v1/config"
else
  code="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' --max-time 20 "$api_url/v1/config")"
  [[ "$code" == 503 ]]
fi
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  printf '\nExit Odds API: %s\n' "$api_url" >> "$GITHUB_STEP_SUMMARY"
fi
