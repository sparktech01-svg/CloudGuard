# CloudGuard: Automated AWS Resource Monitoring and Cost Awareness Using DevOps

## Overview
**CloudGuard** is a serverless AWS resource monitoring and cost-awareness solution built on Terraform, AWS CloudTrail, Amazon EventBridge, AWS Step Functions, AWS Lambda (Node.js 22), Amazon DynamoDB, and Amazon SNS.

CloudGuard automatically detects the creation of supported AWS resources (without requiring manual monitoring tags), tracks their active/provisioned duration in DynamoDB, and sends a one-time **email warning** via Amazon SNS when a resource reaches or exceeds **120 minutes (2 hours)**.

> **Safety Guarantee:** CloudGuard **never** automatically stops, terminates, or deletes any monitored AWS resources. Warnings are purely informational so users can manually review resources and avoid unnecessary AWS expenses.

---

## Supported AWS Resources & Regional Coverage

| Resource Type | Real-Time Detection (EventBridge / CloudTrail) | Periodic Reconciliation API | Monitored Duration & State | Regional Coverage & Limitations |
|---|---|---|---|---|
| **EC2 Instances** | `EC2 Instance State-change Notification` (`running`, `stopped`, `terminated`) + `RunInstances` | `ec2:DescribeInstances` | Continuous `running` duration from `LaunchTime`. Stopped/terminated instances are not warned; restarting resets duration. | Regional. |
| **VPCs** | CloudTrail `CreateVpc` / `DeleteVpc` | `ec2:DescribeVpcs` | Provisioned existence (`available`). | Regional. `DescribeVpcs` does not return a creation timestamp; CloudGuard uses event/discovery time. |
| **Subnets** | CloudTrail `CreateSubnet` / `DeleteSubnet` | `ec2:DescribeSubnets` | Provisioned existence (`available`). | Regional. `DescribeSubnets` does not return a creation timestamp; CloudGuard uses event/discovery time. |
| **EBS Volumes** | CloudTrail `CreateVolume` / `DeleteVolume` | `ec2:DescribeVolumes` | Provisioned existence (`creating`, `available`, `in-use`). | Regional. Uses AWS `CreateTime`. |
| **RDS Instances** | CloudTrail `CreateDBInstance` / `DeleteDBInstance` | `rds:DescribeDBInstances` | Provisioned existence (all non-`deleting` states). | Regional. Uses AWS `InstanceCreateTime`. |
| **NAT Gateways** | CloudTrail `CreateNatGateway` / `DeleteNatGateway` | `ec2:DescribeNatGateways` | Provisioned existence (non-`deleted`/`deleting`). | Regional. Uses AWS `CreateTime`. |
| **Elastic IPs** | CloudTrail `AllocateAddress` / `ReleaseAddress` | `ec2:DescribeAddresses` | Provisioned existence (`allocated` / `associated`). | Regional. `DescribeAddresses` does not return allocation time; CloudGuard uses event/discovery time. |
| **Load Balancers** | CloudTrail `CreateLoadBalancer` / `DeleteLoadBalancer` | `elasticloadbalancing:DescribeLoadBalancers` | Provisioned existence (ELBv2 ALB/NLB/GWLB, non-`failed`). | Regional. Classic ELBs (`elb` v1) are not included. |
| **S3 Buckets** | CloudTrail `CreateBucket` / `DeleteBucket` | `s3:ListAllMyBuckets` + `s3:GetBucketLocation` | Provisioned existence (`active`). | S3 is global; CloudGuard filters buckets to the deployed AWS region via `GetBucketLocation`. Note: CloudTrail `CreateBucket` events are emitted in `us-east-1` for global API calls, so reconciliation handles buckets in other regions. |

---

## Architecture

1. **Real-Time Event Ingestion (`EventBridge -> sfn2 -> init Lambda -> DynamoDB`)**
   - `eventRuleCloudTrail` captures CloudTrail management API calls (`Create*`, `RunInstances`, `AllocateAddress`, `Delete*`, `ReleaseAddress`).
   - `eventRuleEc2State` captures EC2 `running`, `stopped`, and `terminated` state changes.
   - `sfn2` invokes the `init` Lambda (`assets/initAsset/.../index.mjs`), which excludes CloudGuard's own infrastructure (`ManagedBy=CloudGuard` or `CloudGuard*` naming) and records/updates the resource in DynamoDB (`ResourceKey`, `ResourceId`, `ResourceName`, `ResourceType`, `AwsRegion`, `CreationTimestamp`, `MonitoringStartTimestamp`, `CurrentStatus`, `Threshold`, `WarningSentStatus`, `WarningTimestamp`).
2. **Periodic Reconciliation & 120-Minute Evaluation (`EventBridge -> sfn1 -> compareTime Lambda -> SNS`)**
   - `reconcileRule` runs every **5 minutes** (`rate(5 minutes)`) and triggers `sfn1`.
   - `compareTime` Lambda (`assets/compareTimeAsset/.../index.mjs`) scans DynamoDB and queries read-only AWS Describe/List APIs to:
     - Discover any resources missed by CloudTrail/EventBridge.
     - Mark deleted or stopped resources so no false warnings are sent.
     - Compute duration against the **120-minute** threshold.
     - Atomically set `WarningSentStatus = true` (preventing duplicate warnings) and return warning payloads.
   - `sfn1` publishes each warning to the KMS-encrypted SNS topic (`CloudGuard`), which delivers email notifications.

---

## Security & Least-Privilege IAM Permissions

- **No Automatic Termination/Deletion:** Neither Lambdas nor Step Functions have `TerminateInstances`, `DeleteVpc`, `DeleteDBInstance`, `DeleteBucket`, or any resource-modifying permissions on monitored AWS resources.
- **Read-Only Resource Permissions:** `compareTimeRole` only has `Describe*` / `ListAllMyBuckets` / `GetBucketLocation` permissions on monitored AWS services, plus DynamoDB `Scan`/`GetItem`/`PutItem`/`UpdateItem` on the `CloudGuard` table.
- **Self-Exclusion:** CloudGuard's own S3 CloudTrail bucket, DynamoDB table, SNS topics, Step Functions, and Lambdas are tagged `ManagedBy = CloudGuard` and excluded from monitoring.
- **No Hardcoded Credentials:** Terraform uses the standard AWS provider credential chain (environment variables, IAM role, or AWS CLI profile).
- **Encryption at Rest:** DynamoDB, SNS topics, and CloudWatch Log Groups use a customer-managed KMS key (`alias/CloudGuard`) with automatic key rotation enabled.

---

## Configuration (Terraform Variables)

Defined in `cdk.tf.json`:

| Variable | Default | Description |
|---|---|---|
| `ProjectName` | `"CloudGuard"` | Resource name prefix and DynamoDB/SNS name. |
| `Threshold` | `"120"` | Monitoring threshold in minutes (120 minutes = 2 hours). |
| `MonitorGroup` | `"all"` | SNS `Target` message attribute value. |
| `FifoTopic` | `"false"` | Set `"true"` for FIFO SNS topics. |
| `NotificationEmail` | `""` | Optional email address to auto-create an SNS email subscription. |

---

## Deployment Instructions

1. **Configure AWS Credentials & Region** (never hardcode keys in files):
   ```powershell
   $env:AWS_DEFAULT_REGION    = "us-east-1"
   $env:AWS_ACCESS_KEY_ID     = "<YOUR_ACCESS_KEY>"
   $env:AWS_SECRET_ACCESS_KEY = "<YOUR_SECRET_KEY>"
   ```

2. **Initialize & Validate Terraform**:
   ```powershell
   terraform init
   terraform validate
   ```

3. **Plan & Apply**:
   ```powershell
   terraform plan -var="NotificationEmail=you@example.com" -out tfplan
   terraform apply tfplan
   ```

4. **Confirm SNS Email Subscription**:
   Check your inbox for the **AWS Notification - Subscription Confirmation** email and click **Confirm subscription**.

---

## Testing Procedures

CloudGuard includes an automated local test suite (`tests/cloudguard.test.mjs`) using Node.js's built-in `node:test` runner (no external npm dependencies or AWS deployment required).

Run all tests locally:
```powershell
npm test
```

The test suite verifies:
1. Successful resource detection across all 9 resource types + ignoring failed CloudTrail calls.
2. Accurate duration calculation in minutes.
3. **Simulated 2-hour (120-minute) threshold test** using injected timestamps (`T+119m` -> no warning, `T+120m` -> warning triggered) without waiting 2 real hours.
4. Warning email payload formatting (all required fields + manual review advice).
5. Duplicate warning prevention (`WarningSentStatus` idempotency).
6. Deleted and stopped resource handling (no warnings emitted).
7. Exclusion of CloudGuard's own monitoring infrastructure.

---

## CI/CD Workflow (GitHub Actions)

The CI pipeline is defined in `.github/workflows/ci.yml` and runs on `ubuntu-latest` for:
- Pushes to `main`
- Pull requests targeting `main`
- Manual `workflow_dispatch` triggers

### What CI Checks
1. **Node.js 22 & Unit Tests:** Sets up Node.js 22, installs dependencies if a `package-lock.json` is present, and runs `npm test`.
2. **Lambda Archive Verification:** Verifies both Lambda `.mjs` source files and zip packaging on Linux.
3. **Terraform 1.9.5 Validation:** Runs `terraform init -backend=false` and `terraform validate`.

### CI Security Controls
- Uses read-only `contents: read` workflow permissions.
- Never hardcodes AWS credentials, never uploads Terraform state or plan files, and never runs `terraform apply` or `terraform destroy`.
- Future Continuous Delivery (CD) will be added separately using GitHub OIDC authentication, remote Terraform state, and manual deployment approval.

---

## Cost Considerations

- **Lambda & Step Functions:** Executed every 5 minutes for reconciliation and on resource creation/deletion events (typically well within AWS Free Tier or pennies/month). Removed the disconnected VPC/Flow Logs from the original template to avoid VPC/NAT/FlowLog costs.
- **DynamoDB:** `PAY_PER_REQUEST` billing; minimal read/write units for tracked resources.
- **CloudTrail & S3:** The first single-region management trail in an account is free for management events. CloudTrail S3 logs automatically expire after **7 days** via S3 lifecycle rules.
- **SNS:** Email notifications are free up to 1,000/month.

---

## Cleanup Instructions

To delete all CloudGuard resources from your AWS account:

```powershell
terraform destroy
```
