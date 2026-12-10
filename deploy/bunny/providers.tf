# Bunny CDN for trakks.org, managed as code. A separate root from
# deploy/infra so that plans of the Scaleway stack never need the Bunny
# API key, and plans here never touch Scaleway or the AWS CDK stack.
#
# Credentials (never committed):
#   BUNNYNET_API_KEY                            Bunny account API key
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY   Scaleway keys for the state bucket
terraform {
  required_version = ">= 1.10.0"

  required_providers {
    bunnynet = {
      source  = "BunnyWay/bunnynet"
      version = "0.20.3"
    }
  }

  backend "s3" {
    bucket                      = "ungap-live-tofu-state"
    key                         = "trakks/bunny.tfstate"
    region                      = "fr-par"
    endpoints                   = { s3 = "https://s3.fr-par.scw.cloud" }
    skip_credentials_validation = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_s3_checksum            = true
    use_lockfile                = true
  }
}

provider "bunnynet" {}
