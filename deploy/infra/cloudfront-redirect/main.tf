terraform {
  required_version = ">= 1.10.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "us-east-1"
}

# The distribution and its DNS records belong to the existing CDK stack.
# Manage the function here and attach it only after verifying the destination.
resource "aws_cloudfront_function" "legacy_redirect" {
  name    = "the-energy-hour-trakks-redirect"
  runtime = "cloudfront-js-2.0"
  comment = "Send other Trakks artists and www on the-energy-hour.com to their canonical pages"
  publish = true
  code    = file("${path.module}/redirect.js")
}

output "function_arn" {
  value = aws_cloudfront_function.legacy_redirect.arn
}
