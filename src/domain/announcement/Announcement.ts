// 公告投放独立于登录平台。新服务只接受这份清单中的渠道。
export const platformOptions = [
  {value:"wechat",label:"微信"}, {value:"douyin",label:"抖音"},
  {value:"tiktok",label:"TikTok"}, {value:"android",label:"Android"}, {value:"ios",label:"iOS"},
] as const;
export type AnnouncementPlatform = typeof platformOptions[number]["value"] | "bytedance";
export const storedPlatforms: readonly string[] = [...platformOptions.map(item => item.value), "bytedance"];

export const AnnouncementStatus = Object.freeze({
  Draft: "draft",
  Published: "published",
} as const);

export type AnnouncementStatus = typeof AnnouncementStatus[keyof typeof AnnouncementStatus];

export interface AnnouncementImage {
  readonly fileId: string;
  readonly objectKey: string;
  readonly url: string;
  readonly alt: string;
}

export interface Announcement {
  readonly id: string;
  readonly title: string;
  readonly contentHtml: string;
  readonly images: readonly AnnouncementImage[];
  readonly status: AnnouncementStatus;
  readonly platforms: readonly AnnouncementPlatform[];
  readonly pinned?: boolean;
  readonly sortOrder: number;
  readonly autoPopup: boolean;
  readonly startsAt: number;
  readonly endsAt: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly createdBy: string;
  readonly updatedBy: string;
}

export interface PutAnnouncementInput {
  readonly title: string;
  readonly contentHtml: string;
  readonly images: readonly AnnouncementImage[];
  readonly status: AnnouncementStatus;
  readonly platforms: readonly AnnouncementPlatform[];
  readonly pinned?: boolean;
  readonly sortOrder: number;
  readonly autoPopup: boolean;
  readonly startsAt: number;
  readonly endsAt: number;
}
