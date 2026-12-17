import { storedPlatforms, type AnnouncementPlatform } from "../../domain/announcement/Announcement.js";
import { AnnouncementStatus, type Announcement, type AnnouncementImage } from "../../domain/announcement/Announcement.js";
import type { AnnouncementRepository } from "../../domain/announcement/AnnouncementRepository.js";
import type { CloudBaseCollectionReference } from "../persistence/CloudBaseDatabase.js";
import { isMissingDocument } from "../persistence/CloudBaseErrors.js";

const PAGE_SIZE = 100;

export class CloudBaseAnnouncementRepository implements AnnouncementRepository {
  constructor(private readonly collection: CloudBaseCollectionReference) {}

  async findById(id: string): Promise<Announcement | undefined> {
    try {
      const result = await this.collection.doc(id).get();
      return toAnnouncement(result.data[0]);
    } catch (error) {
      if (isMissingDocument(error)) return undefined;
      throw error;
    }
  }

  async listAll(): Promise<readonly Announcement[]> {
    const items: Announcement[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const result = await this.collection.where({}).orderBy("_id", "asc").skip(offset).limit(PAGE_SIZE).get();
      for (const value of result.data) {
        const announcement = toAnnouncement(value);
        if (announcement) items.push(announcement);
      }
      if (result.data.length < PAGE_SIZE) return items;
    }
  }

  async save(announcement: Announcement): Promise<void> {
    await this.collection.doc(announcement.id).set(announcement);
  }

  async delete(id: string): Promise<void> {
    await this.collection.doc(id).remove();
  }
}

function toAnnouncement(value: unknown): Announcement | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.title !== "string" || typeof record.contentHtml !== "string"
    || !isStatus(record.status) || !isPlatforms(record.platforms) || !Array.isArray(record.images)
    || typeof record.sortOrder !== "number" || typeof record.autoPopup !== "boolean"
    || typeof record.startsAt !== "number" || typeof record.endsAt !== "number"
    || typeof record.createdAt !== "number" || typeof record.updatedAt !== "number"
    || typeof record.createdBy !== "string" || typeof record.updatedBy !== "string") return undefined;
  const images = record.images.flatMap((image) => {
    const parsed = toImage(image);
    return parsed ? [parsed] : [];
  });
  if (images.length !== record.images.length) return undefined;
  return {
    id: record.id,
    title: record.title,
    contentHtml: record.contentHtml,
    images,
    status: record.status,
    platforms: record.platforms,
    pinned: record.pinned === true,
    sortOrder: record.sortOrder,
    autoPopup: record.autoPopup,
    startsAt: record.startsAt,
    endsAt: record.endsAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    createdBy: record.createdBy,
    updatedBy: record.updatedBy,
  };
}

function toImage(value: unknown): AnnouncementImage | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const image = value as Record<string, unknown>;
  if (typeof image.fileId !== "string" || typeof image.objectKey !== "string"
    || typeof image.url !== "string" || typeof image.alt !== "string") return undefined;
  return { fileId: image.fileId, objectKey: image.objectKey, url: image.url, alt: image.alt };
}

function isStatus(value: unknown): value is Announcement["status"] {
  return Object.values(AnnouncementStatus).includes(value as Announcement["status"]);
}

function isPlatforms(value: unknown): value is readonly AnnouncementPlatform[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && storedPlatforms.includes(item));
}
