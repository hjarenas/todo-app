#!/usr/bin/env bash
# Lets GitHub Actions deploy this repo to Firebase without any stored key.
# GitHub gets short-lived Google tokens (Workload Identity Federation), and only
# for pushes to main of the repository below.
#
# Run it in Google Cloud Shell (https://shell.cloud.google.com), signed in with the
# Google account that owns the Firebase project:
#
#   bash setup-github-deploy.sh YOUR_FIREBASE_PROJECT_ID
#
# Safe to run more than once.
set -euo pipefail

PROJECT_ID="${1:?Usage: bash setup-github-deploy.sh YOUR_FIREBASE_PROJECT_ID}"
REPO="${REPO:-hjarenas/todo-app}"
POOL="github"
PROVIDER="todo-app"
SA_NAME="github-deploy"
SA="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

echo "==> Using project ${PROJECT_ID}"
gcloud config set project "${PROJECT_ID}" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"

echo "==> Turning on the Google APIs the deploy needs (takes a minute)"
gcloud services enable \
  iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com \
  cloudresourcemanager.googleapis.com serviceusage.googleapis.com \
  firebase.googleapis.com firebasehosting.googleapis.com \
  firebaserules.googleapis.com firestore.googleapis.com

echo "==> Deploy account ${SA}"
if ! gcloud iam service-accounts describe "${SA}" >/dev/null 2>&1; then
  gcloud iam service-accounts create "${SA_NAME}" --display-name="GitHub deploy (${REPO})"
  sleep 10 # new accounts take a moment to become usable
fi

echo "==> Giving it only what deploying needs: Hosting, security rules, read-only project info"
for ROLE in roles/firebasehosting.admin roles/firebaserules.admin roles/firebase.viewer roles/serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${SA}" --role="${ROLE}" --condition=None --quiet >/dev/null
  echo "    ${ROLE}"
done

echo "==> Trusting GitHub, for ${REPO} on main only"
if ! gcloud iam workload-identity-pools describe "${POOL}" --location=global >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create "${POOL}" --location=global --display-name="GitHub Actions"
fi
if ! gcloud iam workload-identity-pools providers describe "${PROVIDER}" \
     --location=global --workload-identity-pool="${POOL}" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers create-oidc "${PROVIDER}" \
    --location=global --workload-identity-pool="${POOL}" \
    --display-name="${REPO}" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
    --attribute-condition="assertion.repository=='${REPO}' && assertion.ref=='refs/heads/main'"
fi
gcloud iam service-accounts add-iam-policy-binding "${SA}" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/attribute.repository/${REPO}" \
  --condition=None --quiet >/dev/null

cat <<EOF

Done. Nothing here is secret. Add these as GitHub repository *variables*
(Settings -> Secrets and variables -> Actions -> Variables), or send them to Claude:

  FIREBASE_PROJECT_ID   ${PROJECT_ID}
  GCP_WIF_PROVIDER      projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/providers/${PROVIDER}
  GCP_SERVICE_ACCOUNT   ${SA}

EOF
