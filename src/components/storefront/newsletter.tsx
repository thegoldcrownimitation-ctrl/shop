import { Sparkles, Instagram, ArrowUpRight, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { brand } from "@/data/store";

const instagramUser = brand.instagram.replace(/\/+$/, "").split("/").pop() ?? "thegoldcrownimitation";
const instagramDm = `https://ig.me/m/${instagramUser}`;

/**
 * Brand updates channel.
 *
 * Replaces the previous email form until a dedicated email marketing backend is connected,
 * directing shoppers to The Gold Crown's official Instagram for new arrivals and festive edits.
 */
export function Newsletter() {
  return (
    <section className="newsletter-section" aria-labelledby="updates-heading">
      <div className="newsletter-inner page-width">
        <div className="newsletter-icon" aria-hidden="true">
          <Sparkles size={28} />
        </div>
        <div>
          <p className="eyebrow">A LITTLE SPARKLE IN YOUR FEED</p>
          <h2 id="updates-heading">Stay in the loop</h2>
          <p>
            Follow us on Instagram for new arrivals, festive edits, and behind-the-scenes previews.
            Email newsletter signups are coming soon.
          </p>
        </div>
        <div className="newsletter-actions">
          <Button asChild className="newsletter-primary-btn">
            <a href={brand.instagram} target="_blank" rel="noreferrer">
              <Instagram size={16} aria-hidden="true" />
              Follow @{instagramUser}
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </Button>
          <Button asChild variant="outline" className="newsletter-outline-btn">
            <a href={instagramDm} target="_blank" rel="noreferrer">
              <MessageCircle size={16} aria-hidden="true" />
              Message Us
            </a>
          </Button>
        </div>
      </div>
    </section>
  );
}
