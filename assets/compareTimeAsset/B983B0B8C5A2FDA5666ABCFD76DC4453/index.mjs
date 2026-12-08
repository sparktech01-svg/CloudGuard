// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0

export const DEFAULT_THRESHOLD_MINUTES = 120;
export const DEFAULT_PROJECT_NAME = "CloudGuard";

export function isExcludedResource({ resourceId = "", resourceName = "", tags = [], projectName = DEFAULT_PROJECT_NAME }) {
  const normalizedProject = String(projectName || DEFAULT_PROJECT_NAME).toLowerCase();
  const idLower = String(resourceId || "").toLowerCase();
  const nameLower = String(resourceName || "").toLowerCase();

  if (idLower.startsWith(normalizedProject) || nameLower.startsWith(normalizedProject)) {
    return true;
  }
  if (idLower.includes("cloudguard") || nameLower.includes("cloudguard")) {
    return true;
  }

  if (Array.isArray(tags)) {
    for (const tag of tags) {
      const key = String(tag?.Key ?? tag?.key ?? "").toLowerCase();
      const val = String(tag?.Value ?? tag?.value ?? "").toLowerCase();
      if ((key === "managedby" || key === "project") && (val === "cloudguard" || val === normalizedProject)) {
        return true;
      }
    }
  }
  return false;
}

export function extractTagName(tags, fallback) {
  if (Array.isArray(tags)) {
    const nameTag = tags.find((t) => (t?.Key ?? t?.key) === "Name");
    if (nameTag && (nameTag.Value ?? nameTag.value)) {
      return String(nameTag.Value ?? nameTag.value);
    }
  }
  return fallback;
}

export function buildResourceKey(resourceType, resourceId) {
  return `${resourceType}#${resourceId}`;
}

export function calculateDurationMinutes(startTimestamp, now = new Date()) {
  const startMs = new Date(startTimestamp).getTime();
  const nowMs = new Date(now).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(nowMs)) {
    return 0;
  }
  return Math.max(0, Math.floor((nowMs - startMs) / (1000 * 60)));
}

export function formatDuration(minutes) {
  const hrs = (minutes / 60).toFixed(1);
  return `${minutes} minutes (${hrs} hours)`;
}

export function formatWarningEmail(resource, durationMinutes) {
  const durationText = formatDuration(durationMinutes);
  const startTime = resource.ResourceType === "EC2"
    ? resource.MonitoringStartTimestamp || resource.CreationTimestamp
    : resource.CreationTimestamp || resource.MonitoringStartTimestamp;

  const subject = `[CloudGuard Warning] ${resource.ResourceType} ${resource.ResourceId} reached ${durationMinutes} min in ${resource.AwsRegion}`;
  const message = [
    "CloudGuard - Automated AWS Resource Monitoring Warning",
    "====================================================",
    `Warning Message: Resource has reached or exceeded the ${resource.Threshold}-minute (2-hour) monitoring threshold.`,
    "",
    `Resource ID:                ${resource.ResourceId}`,
    `Resource Name:              ${resource.ResourceName}`,
    `Resource Type:              ${resource.ResourceType}`,
    `AWS Region:                 ${resource.AwsRegion}`,
    `Creation / Start Time:      ${startTime}`,
    `Current Duration:           ${durationText}`,
    `Current Resource Status:    ${resource.CurrentStatus}`,
    "",
    "Action Recommended:",
    "Please manually review this resource in the AWS Console to verify whether it is still needed and avoid unnecessary AWS expenses.",
    "Note: CloudGuard never automatically stops, terminates, or deletes AWS resources.",
  ].join("\n");

  return {
    Subject: subject.slice(0, 100),
    Message: message,
    ResourceKey: resource.ResourceKey,
    ResourceId: resource.ResourceId,
    ResourceType: resource.ResourceType,
    DurationMinutes: durationMinutes,
  };
}

async function discoverLiveResources(region, projectName, deps = {}) {
  const nowIso = new Date(deps.now || Date.now()).toISOString();
  const liveMap = new Map();

  const addResource = (res) => {
    if (
      isExcludedResource({
        resourceId: res.resourceId,
        resourceName: res.resourceName,
        tags: res.tags,
        projectName,
      })
    ) {
      return;
    }
    const key = buildResourceKey(res.resourceType, res.resourceId);
    liveMap.set(key, {
      resourceKey: key,
      resourceId: res.resourceId,
      resourceName: res.resourceName || res.resourceId,
      resourceType: res.resourceType,
      awsRegion: region,
      creationTimestamp: res.creationTimestamp || nowIso,
      currentStatus: res.currentStatus,
      isMonitoredState: res.isMonitoredState,
    });
  };

  if (deps.discoverResources) {
    const customList = await deps.discoverResources(region);
    for (const item of customList) {
      addResource(item);
    }
    return liveMap;
  }

  // Lazy-load AWS SDK v3 clients (built into Node.js 20 Lambda runtime)
  const [ec2Mod, rdsMod, elbMod, s3Mod] = await Promise.all([
    import("@aws-sdk/client-ec2"),
    import("@aws-sdk/client-rds"),
    import("@aws-sdk/client-elastic-load-balancing-v2"),
    import("@aws-sdk/client-s3"),
  ]);

  const ec2 = deps.ec2Client || new ec2Mod.EC2Client({ region });
  const rds = deps.rdsClient || new rdsMod.RDSClient({ region });
  const elb = deps.elbClient || new elbMod.ElasticLoadBalancingV2Client({ region });
  const s3 = deps.s3Client || new s3Mod.S3Client({ region });

  // 1. EC2 Instances (continuous running duration)
  const ec2Res = await ec2.send(new ec2Mod.DescribeInstancesCommand({}));
  for (const reservation of ec2Res.Reservations || []) {
    for (const inst of reservation.Instances || []) {
      const state = inst.State?.Name || "unknown";
      addResource({
        resourceType: "EC2",
        resourceId: inst.InstanceId,
        resourceName: extractTagName(inst.Tags, inst.InstanceId),
        creationTimestamp: inst.LaunchTime ? new Date(inst.LaunchTime).toISOString() : nowIso,
        currentStatus: state,
        isMonitoredState: state === "running",
        tags: inst.Tags || [],
      });
    }
  }

  // 2. VPCs
  const vpcsRes = await ec2.send(new ec2Mod.DescribeVpcsCommand({}));
  for (const vpc of vpcsRes.Vpcs || []) {
    const state = vpc.State || "available";
    addResource({
      resourceType: "VPC",
      resourceId: vpc.VpcId,
      resourceName: extractTagName(vpc.Tags, vpc.VpcId),
      creationTimestamp: null, // DescribeVpcs does not provide creation time
      currentStatus: state,
      isMonitoredState: state === "available",
      tags: vpc.Tags || [],
    });
  }

  // 3. Subnets
  const subnetsRes = await ec2.send(new ec2Mod.DescribeSubnetsCommand({}));
  for (const subnet of subnetsRes.Subnets || []) {
    const state = subnet.State || "available";
    addResource({
      resourceType: "Subnet",
      resourceId: subnet.SubnetId,
      resourceName: extractTagName(subnet.Tags, subnet.SubnetId),
      creationTimestamp: null, // DescribeSubnets does not provide creation time
      currentStatus: state,
      isMonitoredState: state === "available",
      tags: subnet.Tags || [],
    });
  }

  // 4. EBS Volumes
  const volumesRes = await ec2.send(new ec2Mod.DescribeVolumesCommand({}));
  for (const vol of volumesRes.Volumes || []) {
    const state = vol.State || "available";
    addResource({
      resourceType: "EBS",
      resourceId: vol.VolumeId,
      resourceName: extractTagName(vol.Tags, vol.VolumeId),
      creationTimestamp: vol.CreateTime ? new Date(vol.CreateTime).toISOString() : nowIso,
      currentStatus: state,
      isMonitoredState: state !== "deleting" && state !== "deleted",
      tags: vol.Tags || [],
    });
  }

  // 5. NAT Gateways
  const natRes = await ec2.send(new ec2Mod.DescribeNatGatewaysCommand({}));
  for (const nat of natRes.NatGateways || []) {
    const state = nat.State || "available";
    addResource({
      resourceType: "NATGateway",
      resourceId: nat.NatGatewayId,
      resourceName: extractTagName(nat.Tags, nat.NatGatewayId),
      creationTimestamp: nat.CreateTime ? new Date(nat.CreateTime).toISOString() : nowIso,
      currentStatus: state,
      isMonitoredState: state !== "deleting" && state !== "deleted",
      tags: nat.Tags || [],
    });
  }

  // 6. Elastic IP Addresses
  const eipRes = await ec2.send(new ec2Mod.DescribeAddressesCommand({}));
  for (const addr of eipRes.Addresses || []) {
    if (!addr.AllocationId) continue;
    addResource({
      resourceType: "ElasticIP",
      resourceId: addr.AllocationId,
      resourceName: extractTagName(addr.Tags, addr.PublicIp || addr.AllocationId),
      creationTimestamp: null, // DescribeAddresses does not provide allocation time
      currentStatus: addr.AssociationId ? "associated" : "allocated",
      isMonitoredState: true,
      tags: addr.Tags || [],
    });
  }

  // 7. RDS Instances
  const rdsRes = await rds.send(new rdsMod.DescribeDBInstancesCommand({}));
  for (const db of rdsRes.DBInstances || []) {
    const state = db.DBInstanceStatus || "available";
    addResource({
      resourceType: "RDS",
      resourceId: db.DBInstanceIdentifier,
      resourceName: db.DBInstanceIdentifier,
      creationTimestamp: db.InstanceCreateTime ? new Date(db.InstanceCreateTime).toISOString() : nowIso,
      currentStatus: state,
      isMonitoredState: state !== "deleting",
      tags: db.TagList || [],
    });
  }

  // 8. Load Balancers (ALB / NLB / GWLB via ELBv2)
  const elbRes = await elb.send(new elbMod.DescribeLoadBalancersCommand({}));
  for (const lb of elbRes.LoadBalancers || []) {
    const state = lb.State?.Code || "active";
    addResource({
      resourceType: "LoadBalancer",
      resourceId: lb.LoadBalancerArn,
      resourceName: lb.LoadBalancerName,
      creationTimestamp: lb.CreatedTime ? new Date(lb.CreatedTime).toISOString() : nowIso,
      currentStatus: state,
      isMonitoredState: state !== "failed",
      tags: [],
    });
  }

  // 9. S3 Buckets (filter to current region)
  const s3Res = await s3.send(new s3Mod.ListBucketsCommand({}));
  for (const bucket of s3Res.Buckets || []) {
    if (!bucket.Name) continue;
    let bucketRegion = "us-east-1";
    try {
      const loc = await s3.send(new s3Mod.GetBucketLocationCommand({ Bucket: bucket.Name }));
      bucketRegion = loc.LocationConstraint || "us-east-1";
    } catch {
      continue;
    }
    if (bucketRegion !== region) continue;

    addResource({
      resourceType: "S3",
      resourceId: bucket.Name,
      resourceName: bucket.Name,
      creationTimestamp: bucket.CreationDate ? new Date(bucket.CreationDate).toISOString() : nowIso,
      currentStatus: "active",
      isMonitoredState: true,
      tags: [],
    });
  }

  return liveMap;
}

async function defaultCreateDocClient() {
  const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
  const { DynamoDBDocumentClient } = await import("@aws-sdk/lib-dynamodb");
  return DynamoDBDocumentClient.from(new DynamoDBClient({}));
}

export async function reconcileAndEvaluate(event = {}, deps = {}) {
  const now = deps.now ? new Date(deps.now) : new Date();
  const nowIso = now.toISOString();
  const region = deps.region || event?.Region || process.env.AWS_REGION || "us-east-1";
  const tableName = deps.tableName || event?.TableName || process.env.DYNAMODB_TABLE || DEFAULT_PROJECT_NAME;
  const projectName = deps.projectName || event?.ProjectName || process.env.PROJECT_NAME || DEFAULT_PROJECT_NAME;
  const threshold = Number(deps.threshold ?? event?.Threshold ?? process.env.THRESHOLD_MINUTES ?? DEFAULT_THRESHOLD_MINUTES);

  const docClient = deps.docClient || (await defaultCreateDocClient());
  const { ScanCommand, PutCommand, UpdateCommand } =
    deps.ddbCommands || (await import("@aws-sdk/lib-dynamodb"));

  // 1. Scan existing tracked resources from DynamoDB
  const existingItems = [];
  let exclusiveStartKey;
  do {
    const scanRes = await docClient.send(
      new ScanCommand({
        TableName: tableName,
        ExclusiveStartKey: exclusiveStartKey,
      })
    );
    existingItems.push(...(scanRes.Items || []));
    exclusiveStartKey = scanRes.LastEvaluatedKey;
  } while (exclusiveStartKey);

  const trackedMap = new Map(existingItems.map((item) => [item.ResourceKey, item]));

  // 2. Discover live AWS resources in the region
  const liveMap = await discoverLiveResources(region, projectName, { ...deps, now });

  let discoveredCount = 0;
  let deletedCount = 0;
  const warnings = [];

  // 3. Mark resources that no longer exist in AWS as deleted
  for (const [key, item] of trackedMap.entries()) {
    if (!liveMap.has(key) && item.CurrentStatus !== "deleted") {
      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { ResourceKey: key },
          UpdateExpression: "SET CurrentStatus = :deleted",
          ExpressionAttributeValues: { ":deleted": "deleted" },
        })
      );
      deletedCount++;
    }
  }

  // 4. Reconcile live resources and evaluate 120-minute threshold
  for (const [key, live] of liveMap.entries()) {
    let record = trackedMap.get(key);

    if (!record) {
      if (!live.isMonitoredState) {
        continue;
      }
      record = {
        ResourceKey: key,
        ResourceId: live.resourceId,
        ResourceName: live.resourceName,
        ResourceType: live.resourceType,
        AwsRegion: region,
        CreationTimestamp: live.creationTimestamp || nowIso,
        MonitoringStartTimestamp: live.creationTimestamp || nowIso,
        CurrentStatus: live.currentStatus,
        Threshold: threshold,
        WarningSentStatus: false,
        WarningTimestamp: null,
      };
      await docClient.send(new PutCommand({ TableName: tableName, Item: record }));
      discoveredCount++;
    } else if (!live.isMonitoredState) {
      // Resource is no longer in a monitored state (e.g. EC2 stopped/terminated)
      if (record.CurrentStatus !== live.currentStatus) {
        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { ResourceKey: key },
            UpdateExpression: "SET CurrentStatus = :status",
            ExpressionAttributeValues: { ":status": live.currentStatus },
          })
        );
      }
      continue;
    } else if (live.resourceType === "EC2" && record.CurrentStatus !== "running" && live.isMonitoredState) {
      // EC2 restarted: reset continuous running duration
      record = {
        ...record,
        ResourceName: live.resourceName,
        CreationTimestamp: live.creationTimestamp || record.CreationTimestamp,
        MonitoringStartTimestamp: live.creationTimestamp || nowIso,
        CurrentStatus: live.currentStatus,
        Threshold: threshold,
        WarningSentStatus: false,
        WarningTimestamp: null,
      };
      await docClient.send(new PutCommand({ TableName: tableName, Item: record }));
    } else if (record.CurrentStatus !== live.currentStatus || record.ResourceName !== live.resourceName) {
      // Sync status (e.g. pending -> available) and Name tag without resetting MonitoringStartTimestamp
      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { ResourceKey: key },
          UpdateExpression: "SET CurrentStatus = :status, ResourceName = :name",
          ExpressionAttributeValues: {
            ":status": live.currentStatus,
            ":name": live.resourceName,
          },
        })
      );
      record = {
        ...record,
        CurrentStatus: live.currentStatus,
        ResourceName: live.resourceName,
      };
    }

    // Skip if already warned
    if (record.WarningSentStatus === true) {
      continue;
    }

    const startTime =
      record.ResourceType === "EC2"
        ? live.creationTimestamp || record.MonitoringStartTimestamp || record.CreationTimestamp
        : record.CreationTimestamp || record.MonitoringStartTimestamp;

    const durationMinutes = calculateDurationMinutes(startTime, now);
    const effectiveThreshold = Number(record.Threshold ?? threshold);

    if (durationMinutes >= effectiveThreshold) {
      try {
        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { ResourceKey: key },
            ConditionExpression: "WarningSentStatus = :false",
            UpdateExpression: "SET WarningSentStatus = :true, WarningTimestamp = :ts, CurrentStatus = :status, ResourceName = :name",
            ExpressionAttributeValues: {
              ":false": false,
              ":true": true,
              ":ts": nowIso,
              ":status": live.currentStatus,
              ":name": live.resourceName,
            },
          })
        );
        warnings.push(
          formatWarningEmail(
            {
              ...record,
              ResourceName: live.resourceName,
              CurrentStatus: live.currentStatus,
              Threshold: effectiveThreshold,
            },
            durationMinutes
          )
        );
      } catch (err) {
        if (err?.name !== "ConditionalCheckFailedException") {
          throw err;
        }
      }
    }
  }

  return {
    CheckedCount: liveMap.size,
    DiscoveredCount: discoveredCount,
    DeletedCount: deletedCount,
    WarningCount: warnings.length,
    Warnings: warnings,
  };
}

export const handler = async (event) => {
  return reconcileAndEvaluate(event);
};
