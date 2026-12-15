import React, { useRef, useState } from 'react';
import { Sparkles, Download, AlertCircle, Palette } from 'lucide-react';
import { generateImageApi } from '../services/apiClient';

const PALETTES = [
  { id: 'navy', label: 'Deep Navy & Indigo', bg1: '#090F24', bg2: '#312E81', text: '#F8FAFC', accent: '#818CF8' },
  { id: 'violet', label: 'Midnight Violet', bg1: '#160B2E', bg2: '#5B21B6', text: '#FAF5FF', accent: '#C4B5FD' },
  { id: 'emerald', label: 'Forest Slate', bg1: '#061A17', bg2: '#065F46', text: '#ECFDF5', accent: '#34D399' },
  { id: 'clean', label: 'Swiss Light Editorial', bg1: '#F8FAFC', bg2: '#E2E8F0', text: '#0F172A', accent: '#4F46E5' },
];

export const ImageCreatorView: React.FC<{ allowImageGen?: boolean }> = ({ allowImageGen = true }) => {
  const [prompt, setPrompt] = useState('');
  const [aspectRatio, setAspectRatio] = useState('1:1');
  const [loading, setLoading] = useState(false);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Poster / Social Graphic Designer state (works 100% free & offline)
  const [posterTitle, setPosterTitle] = useState('One Assistant. Every Solution.');
  const [posterSubtitle, setPosterSubtitle] = useState('Writing · Excel · Reports · PDF Studio · Translation');
  const [posterTag, setPosterTag] = useState('MADHU INTELLIGENCE');
  const [selectedPalette, setSelectedPalette] = useState(PALETTES[0]);
  const svgRef = useRef<SVGSVGElement>(null);

  const handleGenerateAiImage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || loading) return;
    if (!allowImageGen) {
      setNotice('AI image generation is currently disabled by administrator settings.');
      return;
    }

    setLoading(true);
    setNotice(null);
    setGeneratedUrl(null);

    try {
      const res = await generateImageApi(prompt.trim(), aspectRatio);
      if (res.available && res.imageDataUrl) {
        setGeneratedUrl(res.imageDataUrl);
      } else {
        setNotice(res.message);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Image generation request failed.');
    } finally {
      setLoading(false);
    }
  };

  const downloadAiImage = () => {
    if (!generatedUrl) return;
    const a = document.createElement('a');
    a.href = generatedUrl;
    a.download = `Madhu_Image_${Date.now()}.png`;
    a.click();
  };

  const downloadPosterPng = () => {
    if (!svgRef.current) return;
    const svgData = new XMLSerializer().serializeToString(svgRef.current);
    const svgBlob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 675;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, 1200, 675);
        canvas.toBlob((blob) => {
          if (blob) {
            const pngUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = pngUrl;
            a.download = 'Madhu_Creative_Banner.png';
            a.click();
            setTimeout(() => URL.revokeObjectURL(pngUrl), 1500);
          }
        }, 'image/png');
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-5xl mx-auto space-y-8">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            Image & Marketing Creative Studio
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Generate AI illustrations when enabled on your API tier, or design downloadable high-resolution social banners and posters on the free tier.
          </p>
        </div>

        {/* AI Image Generation Panel */}
        <form
          onSubmit={handleGenerateAiImage}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-500" />
              AI Illustration & Poster Generator
            </h2>
            <select
              value={aspectRatio}
              onChange={(e) => setAspectRatio(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
            >
              <option value="1:1">1:1 Square</option>
              <option value="16:9">16:9 Banner</option>
              <option value="4:3">4:3 Presentation</option>
              <option value="3:4">3:4 Poster</option>
              <option value="9:16">9:16 Story</option>
            </select>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe an illustration, marketing banner, or educational graphic..."
              className="flex-1 px-4 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="submit"
              disabled={loading || !prompt.trim()}
              className="px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-semibold whitespace-nowrap"
            >
              {loading ? 'Generating...' : 'Generate Image'}
            </button>
          </div>

          {notice && (
            <div className="flex items-start gap-2 p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          {generatedUrl && (
            <div className="space-y-3 pt-2">
              <img
                src={generatedUrl}
                alt={prompt}
                referrerPolicy="no-referrer"
                className="max-h-[420px] rounded-xl border border-slate-200 dark:border-slate-700 object-contain"
              />
              <button
                type="button"
                onClick={downloadAiImage}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                <Download className="w-4 h-4" />
                Download Generated Image
              </button>
            </div>
          )}
        </form>

        {/* Free-Tier Graphic & Banner Builder */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Palette className="w-4 h-4 text-violet-500" />
                Instant Marketing Banner & Poster Designer (Free Tier)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Customize typography and export crisp 1200×675 PNG creatives locally with zero API quota usage.
              </p>
            </div>
            <button
              type="button"
              onClick={downloadPosterPng}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export PNG Banner
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-5 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Header Kicker
                </label>
                <input
                  type="text"
                  value={posterTag}
                  onChange={(e) => setPosterTag(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Main Headline
                </label>
                <input
                  type="text"
                  value={posterTitle}
                  onChange={(e) => setPosterTitle(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Supporting Subtitle
                </label>
                <input
                  type="text"
                  value={posterSubtitle}
                  onChange={(e) => setPosterSubtitle(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                  Color Theme
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {PALETTES.map((pal) => (
                    <button
                      key={pal.id}
                      type="button"
                      onClick={() => setSelectedPalette(pal)}
                      className={`px-3 py-2 rounded-lg text-left text-xs border transition-colors ${
                        selectedPalette.id === pal.id
                          ? 'border-indigo-500 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 font-medium'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {pal.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="lg:col-span-7">
              <svg
                ref={svgRef}
                viewBox="0 0 1200 675"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm"
              >
                <defs>
                  <linearGradient id="bannerBg" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor={selectedPalette.bg1} />
                    <stop offset="100%" stopColor={selectedPalette.bg2} />
                  </linearGradient>
                </defs>
                <rect width="1200" height="675" fill="url(#bannerBg)" />
                <circle cx="1050" cy="120" r="240" fill={selectedPalette.accent} opacity="0.14" />
                <circle cx="140" cy="590" r="190" fill={selectedPalette.accent} opacity="0.1" />
                <text
                  x="84"
                  y="195"
                  fill={selectedPalette.accent}
                  fontSize="24"
                  fontWeight="700"
                  fontFamily="sans-serif"
                  letterSpacing="3"
                >
                  {posterTag.slice(0, 42)}
                </text>
                <text
                  x="84"
                  y="310"
                  fill={selectedPalette.text}
                  fontSize="58"
                  fontWeight="800"
                  fontFamily="sans-serif"
                >
                  {posterTitle.slice(0, 38)}
                </text>
                <text
                  x="84"
                  y="395"
                  fill={selectedPalette.text}
                  opacity="0.82"
                  fontSize="28"
                  fontWeight="400"
                  fontFamily="sans-serif"
                >
                  {posterSubtitle.slice(0, 64)}
                </text>
                <rect x="84" y="470" width="120" height="6" rx="3" fill={selectedPalette.accent} />
              </svg>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
