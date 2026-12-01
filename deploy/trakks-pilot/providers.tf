terraform {
  required_version = ">= 1.10.0"

  required_providers {
    scaleway = {
      source  = "scaleway/scaleway"
      version = "2.83.1"
    }
  }

  backend "local" {
    path = "terraform.tfstate"
  }
}

provider "scaleway" {
  region = "fr-par"
}
