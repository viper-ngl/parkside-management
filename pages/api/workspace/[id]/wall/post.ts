import { AuthenticatedRequest } from '@/lib/withAuth';
import prisma from '@/utils/database';
import { withPermissionCheck } from '@/utils/permissionsManager';
import type { NextApiResponse } from 'next';
import sanitizeHtml from 'sanitize-html';

type Data = {
  success: boolean;
  error?: string;
  post?: any;
};

export default withPermissionCheck(handler, 'post_on_wall');

export async function handler(req: AuthenticatedRequest, res: NextApiResponse<Data>) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  if (!req.auth.userId) {
    return res.status(401).json({ success: false, error: 'Not logged in' });
  }

  const rawWorkspaceId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const workspaceGroupId =
    typeof rawWorkspaceId === 'string' && /^[1-9]\d*$/.test(rawWorkspaceId)
      ? Number(rawWorkspaceId)
      : NaN;

  if (!Number.isSafeInteger(workspaceGroupId) || workspaceGroupId <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid workspace ID' });
  }

  let temporaryFile: string | undefined;

  try {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    let rawContent: unknown = req.body?.content;
    let uploadedFile: any;

    // Text-only posts use JSON and never load Node filesystem/formidable modules.
    // Keep multipart support for existing image clients on compatible runtimes.
    if (contentType.includes('multipart/form-data')) {
      const [{ default: formidable }, mediaUtils] = await Promise.all([
        import('formidable'),
        import('@/utils/media'),
      ]);
      const form = formidable({
        maxFileSize: mediaUtils.maxFileSize,
        maxFiles: 1,
        allowEmptyFiles: false,
        keepExtensions: true,
      });
      const [fields, files] = await form.parse(req);
      rawContent = fields.content?.[0];
      const fileValue = files.file;
      uploadedFile = Array.isArray(fileValue) ? fileValue[0] : fileValue;
      temporaryFile = uploadedFile?.filepath;
    } else if (!contentType.includes('application/json')) {
      return res.status(415).json({
        success: false,
        error: 'Send wall posts as JSON. Image uploads must use multipart/form-data.',
      });
    }

    const content = sanitizeHtml(
      typeof rawContent === 'string' ? rawContent.trim() : '',
      { allowedTags: [], allowedAttributes: {} },
    ).slice(0, 10000);

    if (!content) {
      return res.status(400).json({ success: false, error: 'Missing content' });
    }

    let mediaId: string | undefined;

    if (uploadedFile) {
      const user = await prisma.user.findUnique({
        where: { userid: BigInt(req.auth.userId) },
        include: {
          roles: { where: { workspaceGroupId } },
          workspaceMemberships: { where: { workspaceGroupId } },
        },
      });

      const isAdmin = user?.workspaceMemberships?.[0]?.isAdmin === true;
      const hasPhotoPermission =
        isAdmin || user?.roles?.some((role) => role.permissions?.includes('add_wall_photos'));

      if (!hasPhotoPermission) {
        return res.status(403).json({
          success: false,
          error: "You don't have permission to add photos to wall posts",
        });
      }

      const { saveMedia } = await import('@/utils/media');
      const media = await saveMedia(
        {
          filepath: uploadedFile.filepath,
          originalName: uploadedFile.originalFilename || 'image',
          size: uploadedFile.size,
        },
        BigInt(req.auth.userId),
      );
      mediaId = media.id;
    }

    const post = await prisma.wallPost.create({
      data: {
        content,
        authorId: BigInt(req.auth.userId),
        workspaceGroupId,
        ...(mediaId ? { mediaId } : {}),
      },
      include: {
        author: { select: { username: true, picture: true } },
        media: {
          select: { id: true, mimeType: true, width: true, height: true, size: true },
        },
      },
    });

    return res.status(201).json({
      success: true,
      post: JSON.parse(
        JSON.stringify(post, (_key, value) =>
          typeof value === 'bigint' ? value.toString() : value,
        ),
      ),
    });
  } catch (error) {
    const prismaError = error as {
      code?: string;
      message?: string;
      meta?: unknown;
      stack?: string;
    };
    console.error('[Workspace Wall] Post creation failed:', {
      workspaceGroupId,
      code: prismaError?.code ?? null,
      message: prismaError?.message ?? String(error),
      meta: prismaError?.meta ?? null,
      stack: prismaError?.stack ?? null,
    });

    if (prismaError?.code === 'P2021' || prismaError?.code === 'P2022') {
      return res.status(503).json({
        success: false,
        error: 'The wall database schema is out of date. Apply pending database migrations.',
      });
    }

    return res.status(500).json({
      success: false,
      error: 'Unable to publish the wall post. Please try again.',
    });
  } finally {
    if (temporaryFile) {
      try {
        const fs = await import('node:fs/promises');
        await fs.rm(temporaryFile, { force: true });
      } catch (cleanupError) {
        console.error('[Workspace Wall] Temporary upload cleanup failed:', cleanupError);
      }
    }
  }
}
