import {
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  FolderOpen,
  Link,
  type LucideIcon,
} from 'lucide-react'
import type { ReportKind } from '@/types/reports'

/** The glyph of a report kind, in the list and the detail header. */
export const REPORT_KIND_ICON: Record<ReportKind, LucideIcon> = {
  markdown: FileText,
  html: FileCode,
  pdf: FileText,
  image: FileImage,
  video: FileVideo,
  folder: FolderOpen,
  url: Link,
}

export const REPORT_KIND_LABEL: Record<ReportKind, string> = {
  markdown: 'Markdown',
  html: 'HTML',
  pdf: 'PDF',
  image: 'Image',
  video: 'Video',
  folder: 'Folder',
  url: 'Link',
}
