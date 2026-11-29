import type { PlatformService } from 'tabby-core'

/** Offers a JSON file for saving; returns false when the user cancels */
export async function downloadJson (platform: PlatformService, fileName: string, data: unknown): Promise<boolean> {
    const download = await platform.startDownload(fileName, 0o644, 0)
    if (!download) {
        return false
    }
    try {
        await download.write(new TextEncoder().encode(JSON.stringify(data, null, 2) + '\n'))
    } finally {
        download.close()
    }
    return true
}

/** Reads a JSON file the user picks; null when the user cancels, throws when the file is not JSON */
export async function uploadJson (platform: PlatformService): Promise<unknown|null> {
    const uploads = await platform.startUpload()
    if (!uploads.length) {
        return null
    }
    const upload = uploads[0]
    try {
        const text = new TextDecoder().decode(await upload.read())
        try {
            return JSON.parse(text)
        } catch (error) {
            throw new Error((error as Error).message)
        }
    } finally {
        upload.close()
    }
}
