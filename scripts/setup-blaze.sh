#!/usr/bin/env bash
# One-time setup after switching the Firebase project to the Blaze plan:
#   1. a monthly budget with email alerts at 50%, 90% and 100%
#   2. a kill switch: at 100% the project's billing is turned off automatically
#      (it drops back to the free Spark plan; site and data keep working, the MCP
#      server stops until billing is linked again)
#   3. the accounts and permissions the MCP server and the GitHub deploy need
#
# Run it in Google Cloud Shell (https://shell.cloud.google.com), signed in as the
# project owner, after upgrading to Blaze in the Firebase console:
#
#   bash setup-blaze.sh arenas-todo 2
#
# The second argument is the monthly cap in your billing account's currency (default 2).
# Safe to run more than once.
set -euo pipefail

PROJECT_ID="${1:?Usage: bash setup-blaze.sh PROJECT_ID [MONTHLY_CAP]}"
CAP="${2:-2}"
REGION="europe-west3"
GUARD_URL="https://${PROJECT_ID}.web.app/internal/billing-guard"

gcloud config set project "${PROJECT_ID}" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"

echo "==> Checking the project is on Blaze"
BILLING_ACCOUNT="$(gcloud billing projects describe "${PROJECT_ID}" --format='value(billingAccountName)' | sed 's#billingAccounts/##')"
if [ -z "${BILLING_ACCOUNT}" ]; then
  echo "No billing account is linked. Upgrade to Blaze first: Firebase console -> Upgrade (bottom left)." >&2
  exit 1
fi
CURRENCY="$(gcloud billing accounts describe "${BILLING_ACCOUNT}" --format='value(currencyCode)')"
echo "    billing account ${BILLING_ACCOUNT} (${CURRENCY})"

echo "==> Turning on the APIs Cloud Functions and the budget need (takes a minute or two)"
gcloud services enable \
  cloudfunctions.googleapis.com run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com pubsub.googleapis.com eventarc.googleapis.com \
  cloudbilling.googleapis.com billingbudgets.googleapis.com \
  identitytoolkit.googleapis.com logging.googleapis.com

sa() { # create a service account if missing
  local name="$1" display="$2"
  if ! gcloud iam service-accounts describe "${name}@${PROJECT_ID}.iam.gserviceaccount.com" >/dev/null 2>&1; then
    gcloud iam service-accounts create "${name}" --display-name="${display}" >/dev/null
    sleep 10
  fi
  echo "${name}@${PROJECT_ID}.iam.gserviceaccount.com"
}
grant() { # grant a project role
  gcloud projects add-iam-policy-binding "${PROJECT_ID}" --member="$1" --role="$2" --condition=None --quiet >/dev/null
  echo "    $2 -> ${1#*:}"
}

echo "==> MCP server account: database, sign-in checks, and turning billing off at the cap"
API_SA="$(sa todo-api 'Priorities MCP server')"
grant "serviceAccount:${API_SA}" roles/datastore.user
grant "serviceAccount:${API_SA}" roles/firebaseauth.viewer
grant "serviceAccount:${API_SA}" roles/billing.projectManager

echo "==> GitHub deploy account: may now also deploy the MCP server"
DEPLOY_SA="github-deploy@${PROJECT_ID}.iam.gserviceaccount.com"
for ROLE in roles/cloudfunctions.developer roles/run.admin roles/artifactregistry.admin roles/serviceusage.apiKeysViewer; do
  grant "serviceAccount:${DEPLOY_SA}" "${ROLE}"
done
gcloud iam service-accounts add-iam-policy-binding "${API_SA}" \
  --member="serviceAccount:${DEPLOY_SA}" --role=roles/iam.serviceAccountUser --condition=None --quiet >/dev/null
echo "    roles/iam.serviceAccountUser on ${API_SA} -> ${DEPLOY_SA}"

echo "==> Build account (Cloud Functions builds run as it)"
grant "serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" roles/cloudbuild.builds.builder

echo "==> Kill switch wiring: budget -> Pub/Sub topic -> ${GUARD_URL}"
PUSH_SA="$(sa billing-push 'Budget kill switch messenger')"
gcloud iam service-accounts add-iam-policy-binding "${PUSH_SA}" \
  --member="serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com" \
  --role=roles/iam.serviceAccountTokenCreator --condition=None --quiet >/dev/null
gcloud pubsub topics describe billing-cap >/dev/null 2>&1 || gcloud pubsub topics create billing-cap >/dev/null
if ! gcloud pubsub subscriptions describe billing-cap-guard >/dev/null 2>&1; then
  gcloud pubsub subscriptions create billing-cap-guard --topic=billing-cap \
    --push-endpoint="${GUARD_URL}" --push-auth-service-account="${PUSH_SA}" \
    --push-auth-token-audience=billing-guard --ack-deadline=30 >/dev/null
fi
echo "    topic billing-cap, subscription billing-cap-guard"

echo "==> Monthly budget: ${CAP} ${CURRENCY}, alerts at 50/90/100%, kill switch at 100%"
BUDGET_NAME="${PROJECT_ID} hard cap"
if gcloud billing budgets list --billing-account="${BILLING_ACCOUNT}" --format='value(displayName)' | grep -qx "${BUDGET_NAME}"; then
  echo "    already exists (change the amount in the console: Billing -> Budgets & alerts)"
else
  gcloud billing budgets create --billing-account="${BILLING_ACCOUNT}" \
    --display-name="${BUDGET_NAME}" --budget-amount="${CAP}${CURRENCY}" \
    --filter-projects="projects/${PROJECT_ID}" --calendar-period=month \
    --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 \
    --notifications-rule-pubsub-topic="projects/${PROJECT_ID}/topics/billing-cap" >/dev/null
  echo "    created"
fi

cat <<EOF

Done. Tell Claude, and it will deploy the MCP server.
After the deploy, check the kill switch is listening (sends a harmless "under budget" message):

  gcloud pubsub topics publish billing-cap --message='{"costAmount":0,"budgetAmount":${CAP},"currencyCode":"${CURRENCY}"}'
  sleep 20; gcloud logging read 'textPayload:"Budget check"' --limit=1 --freshness=5m --format='value(textPayload)'

It should print: Budget check: 0 of ${CAP} ${CURRENCY}, under budget.
EOF
