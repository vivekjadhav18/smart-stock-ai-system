import { useState, type FormEvent, type ReactNode } from 'react';
import { Bot, Send, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string;
}

const SAMPLE_QUESTIONS = [
  'Which materials are out of stock?',
  'Which materials need purchasing right now?',
  'Which supplier offers the lowest quotation for Aluminium Rods?',
  'Which materials are approaching expiry?',
  'Which materials have the highest consumption this month?',
  'What is the total value of pending purchase proposals?',
  'Explain the overall inventory and procurement situation this month.',
];

function renderInlineFormatting(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="px-1 py-0.5 bg-slate-200/70 rounded font-mono text-[11px] text-slate-900">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={idx}>{part.slice(1, -1)}</em>;
    }
    return <span key={idx}>{part}</span>;
  });
}

function FormattedMarkdown({ content }: { content: string }) {
  const lines = content.split('\n');
  return (
    <div className="space-y-1.5">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="h-1" />;
        if (line.startsWith('### ')) {
          return (
            <h3 key={idx} className="text-sm font-semibold text-slate-900 pt-1">
              {renderInlineFormatting(line.slice(4))}
            </h3>
          );
        }
        if (line.startsWith('## ')) {
          return (
            <h2 key={idx} className="text-sm font-semibold text-slate-900 pt-1">
              {renderInlineFormatting(line.slice(3))}
            </h2>
          );
        }
        if (line.startsWith('* ') || line.startsWith('- ')) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-2">
              <span aria-hidden="true" className="text-slate-500 mt-0.5">
                •
              </span>
              <span className="flex-1">{renderInlineFormatting(line.slice(2))}</span>
            </div>
          );
        }
        return <p key={idx}>{renderInlineFormatting(line)}</p>;
      })}
    </div>
  );
}

export function AiAssistantModule() {
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Ask any question about current stock levels, shortages, supplier quotations, pending manager approvals, or material wastage. All answers are grounded directly in live database records and strictly read-only.',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function askQuestion(questionText: string) {
    if (!questionText.trim() || loading) return;
    setError(null);
    const userMsg: Message = { id: String(Date.now()), role: 'user', content: questionText.trim() };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    try {
      const res = await apiRequest<{ answer?: string; model?: string; error?: string }>('/ai/ask', {
        method: 'POST',
        body: JSON.stringify({ question: userMsg.content }),
      });
      if (res && typeof res.error === 'string' && res.error.trim()) {
        setError(res.error.trim());
        return;
      }
      const answer = typeof res?.answer === 'string' ? res.answer.trim() : '';
      if (!answer) {
        setError('The AI Analyst returned an empty response. Please try again.');
        return;
      }
      setMessages((prev) => [
        ...prev,
        { id: String(Date.now() + 1), role: 'assistant', content: answer, model: res.model },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to query Gemini AI Assistant.');
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void askQuestion(input);
  }

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Gemini Inventory & Procurement Analyst</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Natural-language operational insights grounded in real-time SQLite inventory, quotation, and wastage queries.
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-md">
          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Read-Only Safeguard Active</span>
        </div>
      </div>

      {/* Quick Prompts */}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Sample inventory analyst questions">
        {SAMPLE_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={loading}
            onClick={() => void askQuestion(q)}
            className="px-3 py-1.5 text-xs bg-white border border-slate-200 hover:border-blue-600 hover:text-blue-700 text-slate-700 rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            {q}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="p-3.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
          {error}
        </div>
      )}

      {/* Conversation Container */}
      <div className="bg-white border border-slate-200 rounded-md flex flex-col h-[520px]">
        <div
          className="flex-1 overflow-y-auto p-5 space-y-4"
          role="log"
          aria-live="polite"
          aria-label="AI Analyst conversation"
        >
          {messages.map((m) => (
            <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-3xl rounded-md px-4 py-3 text-xs leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-slate-900 text-white whitespace-pre-wrap'
                    : 'bg-slate-50 border border-slate-200 text-slate-800'
                }`}
              >
                {m.role === 'assistant' && (
                  <div className="flex items-center gap-1.5 font-semibold text-slate-900 mb-1.5">
                    <Bot className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                    <span>SmartStock AI Analyst</span>
                  </div>
                )}
                {m.role === 'assistant' ? <FormattedMarkdown content={m.content} /> : <div>{m.content}</div>}
              </div>
            </div>
          ))}
          {loading && (
            <div className="flex justify-start" role="status">
              <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-3 text-xs text-slate-600">
                Querying live inventory ledger and analyzing facts...
              </div>
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="p-3 border-t border-slate-200 flex items-center gap-2">
          <label htmlFor="ai-query-input" className="sr-only">
            Ask a question about inventory, quotations, or procurement
          </label>
          <input
            id="ai-query-input"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about stockouts, quotations, reorder dates, or monthly consumption..."
            className="flex-1 px-3.5 py-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Ask Analyst</span>
          </button>
        </form>
      </div>
    </div>
  );
}
