/** Builds the URL slug of a post title: lowercase ASCII letters and digits joined by "-". */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The post URL for a title. */
export function postPath(title: string): string {
  return `/posts/${slugify(title)}`;
}
