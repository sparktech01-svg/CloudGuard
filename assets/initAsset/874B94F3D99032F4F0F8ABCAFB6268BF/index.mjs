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

export function parseIncomingEvent(event) {
  const source = event?.source;
  const detailType = event?.["detail-type"];
  const detail = event?.detail || {};
  const region = event?.region || detail?.awsRegion || process.env.AWS_REGION || "us-east-1";
  const eventTime = event?.time || detail?.eventTime || new Date().toISOString();

  // 1. EC2 Instance State-change Notification
  if (source === "aws.ec2" && detailType === "EC2 Instance State-change Notification") {
    const instanceId = detail["instance-id"];
    const state = detail.state;
    if (!instanceId || !state) return [];

    const action = state === "running" ? "upsert" : "status_update";
    return [
      {
        action,
        resourceType: "EC2",
        resourceId: instanceId,
        resourceName: instanceId,
        awsRegion: region,
        creationTimestamp: eventTime,
        monitoringStartTimestamp: eventTime,
        currentStatus: state,
        tags: [],
      },
    ];
  }

  // 2. AWS API Call via CloudTrail
  if (detailType === "AWS API Call via CloudTrail") {
    // Ignore failed API calls
    if (detail.errorCode || detail.errorMessage) {
      return [];
    }

    const eventName = detail.eventName;
    const req = detail.requestParameters || {};
    const res = detail.responseElements || {};

    switch (eventName) {
      case "RunInstances": {
        const items = res?.instancesSet?.items || [];
        return items
          .filter((item) => item?.instanceId)
          .map((item) => ({
            action: "upsert",
            resourceType: "EC2",
            resourceId: item.instanceId,
            resourceName: item.instanceId,
            awsRegion: region,
            creationTimestamp: item.launchTime || eventTime,
            monitoringStartTimestamp: item.launchTime || eventTime,
            currentStatus: "running",
            tags: [],
          }));
      }

      case "CreateVpc": {
        const vpcId = res?.vpc?.vpcId;
        if (!vpcId) return [];
        return [
          {
            action: "upsert",
            resourceType: "VPC",
            resourceId: vpcId,
            resourceName: vpcId,
            awsRegion: region,
            creationTimestamp: eventTime,
            monitoringStartTimestamp: eventTime,
            currentStatus: res?.vpc?.state || "available",
            tags: [],
          },
        ];
      }

      case "DeleteVpc": {
        const vpcId = req?.vpcId;
        return vpcId
          ? [{ action: "delete", resourceType: "VPC", resourceId: vpcId, awsRegion: region, currentStatus: "deleted" }]
          : [];
      }

      case "CreateSubnet": {
        const subnetId = res?.subnet?.subnetId;
        if (!subnetId) return [];
        return [
          {
            action: "upsert",
            resourceType: "Subnet",
            resourceId: subnetId,
            resourceName: subnetId,
            awsRegion: region,
            creationTimestamp: eventTime,
            monitoringStartTimestamp: eventTime,
            currentStatus: res?.subnet?.state || "available",
            tags: [],
          },
        ];
      }

      case "DeleteSubnet": {
        const subnetId = req?.subnetId;
        return subnetId
          ? [{ action: "delete", resourceType: "Subnet", resourceId: subnetId, awsRegion: region, currentStatus: "deleted" }]
          : [];
      }

      case "CreateVolume": {
        const volumeId = res?.volumeId;
        if (!volumeId) return [];
        return [
          {
            action: "upsert",
            resourceType: "EBS",
            resourceId: volumeId,
            resourceName: volumeId,
            awsRegion: region,
            creationTimestamp: res?.createTime || eventTime,
            monitoringStartTimestamp: res?.createTime || eventTime,
            currentStatus: res?.status || "creating",
            tags: [],
          },
        ];
      }

      case "DeleteVolume": {
        const volumeId = req?.volumeId;
        return volumeId
          ? [{ action: "delete", resourceType: "EBS", resourceId: volumeId, awsRegion: region, currentStatus: "deleted" }]
          : [];
      }

      case "CreateDBInstance": {
        const dbId = res?.dBInstanceIdentifier || req?.dBInstanceIdentifier;
        if (!dbId) return [];
        return [
          {
            action: "upsert",
            resourceType: "RDS",
            resourceId: dbId,
            resourceName: dbId,
            awsRegion: region,
            creationTimestamp: res?.instanceCreateTime || eventTime,
            monitoringStartTimestamp: res?.instanceCreateTime || eventTime,
            currentStatus: res?.dBInstanceStatus || "creating",
            tags: [],
          },
        ];
      }

      case "DeleteDBInstance": {
        const dbId = req?.dBInstanceIdentifier;
        return dbId
          ? [{ action: "delete", resourceType: "RDS", resourceId: dbId, awsRegion: region, currentStatus: "deleted" }]
          : [];
      }

      case "CreateNatGateway": {
        const natGw = res?.CreateNatGatewayResponse?.natGateway || res?.natGateway;
        const natId = natGw?.natGatewayId;
        if (!natId) return [];
        return [
          {
            action: "upsert",
            resourceType: "NATGateway",
            resourceId: natId,
            resourceName: natId,
            awsRegion: region,
            creationTimestamp: natGw?.createTime || eventTime,
            monitoringStartTimestamp: natGw?.createTime || eventTime,
            currentStatus: natGw?.state || "pending",
            tags: [],
          },
        ];
      }

      case "DeleteNatGateway": {
        const natId = req?.natGatewayId;
        return natId
          ? [{ action: "delete", resourceType: "NATGateway", resourceId: natId, awsRegion: region, currentStatus: "deleted" }]
          : [];
      }

      case "AllocateAddress": {
        const allocId = res?.allocationId;
        if (!allocId) return [];
        return [
          {
            action: "upsert",
            resourceType: "ElasticIP",
            resourceId: allocId,
            resourceName: res?.publicIp || allocId,
            awsRegion: region,
            creationTimestamp: eventTime,
            monitoringStartTimestamp: eventTime,
            currentStatus: "allocated",
            tags: [],
          },
        ];
      }

      case "ReleaseAddress": {
        const allocId = req?.allocationId;
        return allocId
          ? [{ action: "delete", resourceType: "ElasticIP", resourceId: allocId, awsRegion: region, currentStatus: "deleted" }]
          : [];
      }

      case "CreateLoadBalancer": {
        const lbs = res?.loadBalancers || [];
        return lbs
          .filter((lb) => lb?.loadBalancerArn || lb?.loadBalancerName)
          .map((lb) => ({
            action: "upsert",
            resourceType: "LoadBalancer",
            resourceId: lb.loadBalancerArn || lb.loadBalancerName,
            resourceName: lb.loadBalancerName || lb.loadBalancerArn,
            awsRegion: region,
            creationTimestamp: lb.createdTime || eventTime,
            monitoringStartTimestamp: lb.createdTime || eventTime,
            currentStatus: lb?.state?.code || "provisioning",
            tags: [],
          }));
      }

      case "DeleteLoadBalancer": {
        const lbId = req?.loadBalancerArn || req?.loadBalancerName;
        return lbId
          ? [{ action: "delete", resourceType: "LoadBalancer", resourceId: lbId, awsRegion: region, currentStatus: "deleted" }]
          : [];
      }

      case "CreateBucket": {
        const bucketName = req?.bucketName;
        if (!bucketName) return [];
        return [
          {
            action: "upsert",
            resourceType: "S3",
            resourceId: bucketName,
            resourceName: bucketName,
            awsRegion: region,
            creationTimestamp: eventTime,
            monitoringStartTimestamp: eventTime,
            currentStatus: "active",
            tags: [],
          },
        ];
      }

      case "DeleteBucket": {
        const bucketName = req?.bucketName;
        return bucketName
          ? [{ action: "delete", resourceType: "S3", resourceId: bucketName, awsRegion: region, currentStatus: "deleted" }]
          : [];
      }

      default:
        return [];
    }
  }

  return [];
}

async function defaultCreateDocClient() {
  const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
  const { DynamoDBDocumentClient } = await import("@aws-sdk/lib-dynamodb");
  return DynamoDBDocumentClient.from(new DynamoDBClient({}));
}

export async function handleEvent(event, deps = {}) {
  const tableName = deps.tableName || event?.TableName || process.env.DYNAMODB_TABLE || DEFAULT_PROJECT_NAME;
  const projectName = deps.projectName || event?.ProjectName || process.env.PROJECT_NAME || DEFAULT_PROJECT_NAME;
  const threshold = Number(deps.threshold ?? event?.Threshold ?? process.env.THRESHOLD_MINUTES ?? DEFAULT_THRESHOLD_MINUTES);

  const rawEvent = event?.Event || event;
  const records = parseIncomingEvent(rawEvent);
  if (records.length === 0) {
    return { processed: 0, skipped: 0, records: [] };
  }

  const docClient = deps.docClient || (await defaultCreateDocClient());
  const { PutCommand, UpdateCommand } = deps.ddbCommands || (await import("@aws-sdk/lib-dynamodb"));

  let processed = 0;
  let skipped = 0;
  const results = [];

  for (const rec of records) {
    if (
      isExcludedResource({
        resourceId: rec.resourceId,
        resourceName: rec.resourceName,
        tags: rec.tags,
        projectName,
      })
    ) {
      skipped++;
      results.push({ resourceId: rec.resourceId, resourceType: rec.resourceType, status: "excluded" });
      continue;
    }

    const resourceKey = buildResourceKey(rec.resourceType, rec.resourceId);

    if (rec.action === "upsert") {
      const item = {
        ResourceKey: resourceKey,
        ResourceId: rec.resourceId,
        ResourceName: rec.resourceName || rec.resourceId,
        ResourceType: rec.resourceType,
        AwsRegion: rec.awsRegion,
        CreationTimestamp: rec.creationTimestamp,
        MonitoringStartTimestamp: rec.monitoringStartTimestamp,
        CurrentStatus: rec.currentStatus,
        Threshold: threshold,
        WarningSentStatus: false,
        WarningTimestamp: null,
      };

      // For EC2 transitioning to running, overwrite to reset continuous running duration.
      // For other resources, use attribute_not_exists so duplicate CloudTrail events don't reset tracking.
      const putParams =
        rec.resourceType === "EC2"
          ? { TableName: tableName, Item: item }
          : { TableName: tableName, Item: item, ConditionExpression: "attribute_not_exists(ResourceKey)" };

      try {
        await docClient.send(new PutCommand(putParams));
        processed++;
        results.push({ resourceKey, action: "tracked" });
      } catch (err) {
        if (err?.name === "ConditionalCheckFailedException") {
          skipped++;
          results.push({ resourceKey, action: "already_tracked" });
        } else {
          throw err;
        }
      }
    } else {
      // status_update (EC2 stopped/terminated) or delete
      try {
        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { ResourceKey: resourceKey },
            ConditionExpression: "attribute_exists(ResourceKey)",
            UpdateExpression: "SET CurrentStatus = :status",
            ExpressionAttributeValues: {
              ":status": rec.currentStatus || "deleted",
            },
          })
        );
        processed++;
        results.push({ resourceKey, action: "updated_status", currentStatus: rec.currentStatus });
      } catch (err) {
        if (err?.name === "ConditionalCheckFailedException") {
          skipped++;
          results.push({ resourceKey, action: "not_tracked" });
        } else {
          throw err;
        }
      }
    }
  }

  return { processed, skipped, results };
}

export const handler = async (event) => {
  return handleEvent(event);
};
