import { isUpdaterFeatureBuilt, type ProductConfig } from "./product";

export interface PrivacySection {
  id: string;
  title: string;
  points: string[];
}

export type OpenSourceCategory = "platform" | "runtime" | "ui" | "assets" | "updater";

export interface OpenSourceNoticeItem {
  id: string;
  name: string;
  version: string;
  license: string;
  author: string;
  homepage: string;
  category: OpenSourceCategory;
  licenseText: string;
}

export interface OpenSourceNoticesManifest {
  schemaVersion: number;
  projectLicense: {
    name: string;
    spdx: string;
    copyright: string;
    text: string;
  };
  items: OpenSourceNoticeItem[];
}

export const PRIVACY_POLICY_UPDATED_DATE = "2026 年 12 月";

export function getPrivacyPolicySections(
  product: Pick<ProductConfig, "productName" | "dataFolderName" | "repositoryUrl" | "update">,
  options: { hasUpdater?: boolean } = {},
): PrivacySection[] {
  const name = product.productName || "会话漫游机";
  const dataFolder = product.dataFolderName || "ChatRoamer";
  const hasUpdater = options.hasUpdater ?? isUpdaterFeatureBuilt(product as ProductConfig);
  const repoLabel = product.repositoryUrl
    ? product.repositoryUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "")
    : "";

  const externalPoints: string[] = [];
  if (hasUpdater) {
    externalPoints.push(
      "软件更新与版本说明：本软件会向构建配置指定的更新托管服务（如 GitHub Releases）发起检查与增量下载请求。此类请求不包含本地对话或个人文件，但常规网络连接过程会向托管方传输基础网络元数据（如 IP 地址、请求时间与客户端版本），受对应托管方隐私政策约束。",
    );
  }
  externalPoints.push(
    "第三方 AI 助手调用：当你通过本软件发起续聊、新建对话或跨助手协作时，实际网络请求由你本机已安装的第三方 AI 助手程序直接发往其对应模型服务商并受其各自隐私条款约束；本软件不代管、不记录也不上传你的第三方账号凭据。",
    "外部链接与第三方扩展：仅在你主动点击外部链接或导入外部插件与主题包时访问目标地址；非官方扩展的数据行为由其提供方独立负责。所有外部网络请求均遵循你当前系统的代理设置。",
  );

  const feedbackPoint = repoLabel
    ? `如对本软件的数据处理方式有任何疑问或安全反馈，可通过开源仓库（${repoLabel}）提交 Issue 与维护者联系。`
    : "如对本软件的数据处理方式有任何疑问或安全反馈，请通过本发行版提供的官方渠道与维护者联系。";

  return [
    {
      id: "no-collection",
      title: "我们不收集你的个人数据",
      points: [
        `${name}为纯本地运行的桌面工具，不要求注册或登录账号，开发者不运营用于存储用户对话的云端服务器。`,
        "本软件不植入第三方统计 SDK、广告追踪器、使用行为遥测或静默崩溃上报组件，开发者无法查看或获取你的对话内容及本地文件。",
      ],
    },
    {
      id: "local-storage",
      title: "本地数据读取与写入范围",
      points: [
        `对话解析与索引：仅在你启用对应数据源插件后，读取本机对应 AI 客户端的标准存储路径（或你手动指定的目录）以生成全文索引与展示界面；索引、收藏、标签及偏好配置均保存在本机数据目录（默认位于系统用户数据目录下的 ${dataFolder} 文件夹）。`,
        "主动触发的写入操作：仅在你明确操作时执行本地写入，包括创建、续跑、重命名或归档会话、导出文档，以及在「MCP 与本地助手连接」中写入或修复已授权客户端的配置文件。",
      ],
    },
    {
      id: "local-loopback-mcp",
      title: "本机回环服务与 MCP 授权边界",
      points: [
        "本软件内置的本地服务仅绑定本机回环地址（127.0.0.1），不向局域网或公网暴露监听端口。",
        "本地 MCP 服务仅在你主动开启并勾选授权数据源后，才允许本机已连接的 AI 助手按所选范围检索上下文或协同会话；你可随时关闭服务、撤回单项来源授权或断开客户端连接。",
      ],
    },
    {
      id: "external-network",
      title: "外部网络通信与第三方服务",
      points: externalPoints,
    },
    {
      id: "user-control",
      title: "你的控制权与数据清除",
      points: [
        "你可随时在「插件中心」停用或移除任意对话数据源，也可在「设置」中查看或迁移本软件的数据目录。",
        `卸载${name}并手动删除本软件的数据目录即可彻底清除本应用产生的全部索引、缓存与配置，不会删除你原有 AI 客户端中的历史对话文件。`,
      ],
    },
    {
      id: "updates-and-contact",
      title: "政策修订与联系反馈",
      points: [
        "本隐私政策可能随软件功能调整而更新，最新文本将随对应版本离线内置于「关于」页面中。",
        feedbackPoint,
      ],
    },
  ];
}

export function renderPrivacyMarkdown(
  product: Pick<
    ProductConfig,
    "productName" | "englishName" | "dataFolderName" | "repositoryUrl" | "update" | "author" | "copyrightYear"
  >,
  options: { hasUpdater?: boolean } = {},
): string {
  const sections = getPrivacyPolicySections(product, options);
  const lines = [
    `# ${product.productName}（${product.englishName}）隐私政策`,
    "",
    `更新日期：${PRIVACY_POLICY_UPDATED_DATE}`,
    "",
    `本隐私政策说明${product.productName}桌面端及其内置组件在本机处理数据的方式、外部网络通信边界以及你对个人数据的控制权。`,
    "",
  ];
  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i];
    lines.push(`## ${i + 1}. ${sec.title}`, "");
    for (const point of sec.points) {
      lines.push(`- ${point}`);
    }
    lines.push("");
  }
  lines.push("---", "", `© ${product.author}, ${product.copyrightYear}`, "");
  return lines.join("\n");
}

export function getVisibleOpenSourceNotices(
  items: readonly OpenSourceNoticeItem[],
  options: { hasUpdater?: boolean } = {},
): OpenSourceNoticeItem[] {
  const hasUpdater = options.hasUpdater ?? isUpdaterFeatureBuilt();
  return items.filter((item) => hasUpdater || item.category !== "updater");
}
