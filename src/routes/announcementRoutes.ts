import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import type { CosStorageConfig } from "../config/CosStorageConfig.js";
import type { FileStorage } from "../domain/file/FileStorage.js";
import { AdminFileService, MAX_UPLOAD_BYTES } from "../domain/file/AdminFileService.js";
import { AdminFileError } from "../domain/file/AdminFileErrors.js";
import { validAnnouncementImage } from "../domain/file/UploadObjectKey.js";
import { platformOptions, type PutAnnouncementInput, type AnnouncementPlatform } from "../domain/announcement/Announcement.js";
import { AnnouncementError } from "../domain/announcement/AnnouncementErrors.js";
import type { AnnouncementService } from "../domain/announcement/AnnouncementService.js";
import type { RebuildAdminOptions } from "../admin/RebuildAdminRoutes.js";

export interface AnnouncementFiles {
  config: CosStorageConfig;
  storage?: FileStorage;
}

const channels = platformOptions.map(option => option.value);
type Params = {announcementId: string};
type ListQuery = {platform: AnnouncementPlatform; page?: number; pageSize?: number};

function publicHeaders(request: FastifyRequest, reply: FastifyReply) {
  reply.header("cache-control","no-store");
  const origin = request.headers.origin;
  if (origin && /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) {
    reply.header("access-control-allow-origin",origin).header("vary","Origin");
  }
}

export function registerPublicAnnouncements(app: FastifyInstance, service: AnnouncementService) {
  const options = {schema:{querystring:publicAnnouncementListQuerySchema}};
  app.get<{Querystring:ListQuery}>("/v1/announcements", options, async (request, reply) => {
    publicHeaders(request, reply);
    return {code:0, data:await service.listPublic(request.query)};
  });
  app.get<{Params:Params; Querystring:Pick<ListQuery,"platform">}>("/v1/announcements/:announcementId", {
    schema:{params:announcementIdParamsSchema, querystring:publicAnnouncementDetailQuerySchema},
  }, async (request, reply) => {
    publicHeaders(request, reply);
    try {
      return {code:0, data:await service.getPublic(request.params.announcementId,request.query.platform)};
    } catch (error) {
      if (error instanceof AnnouncementError) return reply.code(error.statusCode).send({code:error.code});
      throw error;
    }
  });
}

export function registerAdminAnnouncements(admin: FastifyInstance, options: RebuildAdminOptions,
  service: AnnouncementService, files: AnnouncementFiles, now: () => number,
  token: (request: FastifyRequest) => string | undefined, success: (request: FastifyRequest, data: unknown) => unknown) {
  const environment = options.environment;
  const uploads = new AdminFileService({
    auth:options.auth, audits:options.audits, announcementEnvironment:environment, now,
    storageConfig:files.config, ...(files.storage ? {storage:files.storage} : {}),
  });
  const context = (request: FastifyRequest) => ({requestId:request.id,ip:request.ip});
  const input = (body: PutAnnouncementInput) => {
    if (!body.images.every(image => validAnnouncementImage(environment, files.config.publicBaseUrl, image))) {
      throw new AnnouncementError("INVALID_ANNOUNCEMENT","请使用当前环境上传的公告图片",400);
    }
    return body;
  };
  const write = {bodyLimit:128 * 1024, schema:{body:announcementBodySchema}};
  const byId = {schema:{params:announcementIdParamsSchema}};
  type Query = Parameters<AnnouncementService["listAdmin"]>[1];
  admin.get<{Querystring:Query}>("/announcements", {schema:{querystring:adminAnnouncementListQuerySchema}}, async request => {
    const result = await service.listAdmin(token(request),request.query);
    return success(request,{...result,platformOptions});
  });
  admin.get<{Params:Params}>("/announcements/:announcementId", byId, async request =>
    success(request,await service.getAdmin(token(request),request.params.announcementId)));
  admin.post<{Body:PutAnnouncementInput}>("/announcements", write, async request =>
    success(request,await service.create(token(request),input(request.body),context(request))));
  admin.put<{Params:Params; Body:PutAnnouncementInput}>("/announcements/:announcementId", {
    ...write, schema:{...write.schema,...byId.schema},
  }, async request =>
    success(request,await service.update(token(request),request.params.announcementId,input(request.body),context(request))));
  admin.delete<{Params:Params}>("/announcements/:announcementId", byId, async request =>
    success(request,await service.delete(token(request),request.params.announcementId,context(request))));

  void admin.register(multipart,{limits:{files:1,fields:0,fileSize:MAX_UPLOAD_BYTES+1}});
  admin.post("/announcements/images", {bodyLimit:MAX_UPLOAD_BYTES+16384}, async request => {
    const session = token(request);
    await options.auth.authenticate(session);
    if (!request.isMultipart()) throw new AdminFileError("INVALID_UPLOAD","请选择图片文件",400);
    const file = await request.file();
    if (!file || file.fieldname !== "file") throw new AdminFileError("FILE_REQUIRED","请选择图片文件",400);
    const body = await file.toBuffer();
    return success(request,await uploads.upload(session,{filename:file.filename,body},context(request)));
  });
}

const announcementIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["announcementId"],
  properties: { announcementId: { type: "string", minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9_-]+$" } },
} as const;

const publicAnnouncementListQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["platform"],
  properties: {
    platform: { type: "string", enum: channels },
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 50 },
  },
} as const;

const publicAnnouncementDetailQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["platform"],
  properties: { platform: { type: "string", enum: channels } },
} as const;

const adminAnnouncementListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 50 },
    status: { type: "string", enum: ["draft", "published"] },
    platform: { type: "string", enum: channels },
    keyword: { type: "string", maxLength: 100 },
  },
} as const;

const announcementBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "contentHtml", "images", "status", "platforms", "sortOrder", "autoPopup", "startsAt", "endsAt"],
  properties: {
    title: { type: "string", minLength: 1, maxLength: 100 },
    contentHtml: { type: "string", minLength: 1, maxLength: 30_000 },
    images: {
      type: "array",
      maxItems: 9,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["fileId", "objectKey", "url", "alt"],
        properties: {
          fileId: { type: "string", minLength: 1, maxLength: 128 },
          objectKey: { type: "string", minLength: 1, maxLength: 512 },
          url: { type: "string", minLength: 1, maxLength: 2_048 },
          alt: { type: "string", maxLength: 200 },
        },
      },
    },
    status: { type: "string", enum: ["draft", "published"] },
    platforms: { type: "array", minItems: 1, maxItems: channels.length, uniqueItems: true, items: { type: "string", enum: channels } },
    sortOrder: { type: "integer", minimum: -100_000, maximum: 100_000 },
    pinned: { type: "boolean" },
    autoPopup: { type: "boolean" },
    startsAt: { type: "integer", minimum: 0 },
    endsAt: { type: "integer", minimum: 0 },
  },
} as const;
