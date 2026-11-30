import { NextRequest, NextResponse } from 'next/server'
import { generateText } from 'ai'
import { createClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const maxDuration = 60

const MAX_BYTES = 6 * 1024 * 1024

const INSTRUCCIONES = `You transcribe photos of handwritten or printed product order lists for a beauty/pharmacy distributor.
Output ONLY the transcribed list as plain text, one product per line, no commentary, no markdown, no bullets.
Rules:
- Put the quantity first, then the product as written: "12 Shampoo Hair Plus 16 oz".
- Keep the writer's words and abbreviations exactly (e.g. "HP", "blue", "dz"); do not translate or expand them.
- Keep sizes like "16 oz", "4oz", "1 gal".
- If a line is a family/brand heading followed by shades or variants, write it as "Family:" and put each variant on its own line with its quantity, e.g. "Nutrisse Tintes:" then "10 - 6".
- Keep lines like "(3 c/u)" as written.
- If a line only names a warehouse or section, keep it alone on its line.
- Skip crossed-out lines, dates, signatures, totals and prices.
- If you cannot read a word, write your best guess; never invent extra lines.
- If the image has no order list, output nothing.`

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const form = await request.formData().catch(() => null)
  const archivo = form?.get('imagen')
  if (!(archivo instanceof File)) {
    return NextResponse.json({ error: 'No image received' }, { status: 400 })
  }
  if (!archivo.type.startsWith('image/')) {
    return NextResponse.json({ error: 'The file must be an image' }, { status: 400 })
  }
  if (archivo.size > MAX_BYTES) {
    return NextResponse.json({ error: 'The image is too large' }, { status: 413 })
  }

  try {
    const bytes = new Uint8Array(await archivo.arrayBuffer())
    const { text } = await generateText({
      model: 'google/gemini-2.5-flash',
      system: INSTRUCCIONES,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Transcribe this order list.' },
            { type: 'file', data: bytes, mediaType: archivo.type },
          ],
        },
      ],
    })
    const limpio = text
      .replace(/```[a-z]*\n?/gi, '')
      .split('\n')
      .map((l) => l.replace(/^\s*[-•*]\s+/, '').trimEnd())
      .filter((l) => l.trim())
      .join('\n')
    return NextResponse.json({ texto: limpio })
  } catch (e) {
    console.error('nota-imagen error:', e)
    return NextResponse.json({ error: 'Could not read the photo. Try again.' }, { status: 502 })
  }
}
