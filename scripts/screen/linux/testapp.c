/* Test window program for the Linux screen scenarios (GTK 3).
 *
 * Window A: a menu bar (File > Mark, File > Twin twice, Edit > Clear), a status line, the
 * buttons Bump and Target, the check box Flag, the entry Field, a password entry, a pad that
 * reports presses and drags, a long text in a scrolling area and a magenta marker.
 * Window B: its own status line, the entry Other, the button Dead (does nothing), the button
 * Grab (brings window B forward, to prove that focus changes are noticed) and a green marker.
 *
 * Usage: numaru-screen-testapp [--a X,Y] [--b X,Y] [--no-b]
 */
#include <gtk/gtk.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

static GtkWidget *status_a, *status_b;
static int bumps, pad_x, pad_y;
static int repair_check;

static void switch_focus(GtkEditable *field, gpointer view)
{
	gtk_widget_grab_focus(GTK_WIDGET(view));
}

static void say(GtkWidget *label, const char *format, ...)
{
	char text[160];
	va_list list;
	va_start(list, format);
	vsnprintf(text, sizeof text, format, list);
	va_end(list);
	gtk_label_set_text(GTK_LABEL(label), text);
}

static void on_bump(GtkButton *button, gpointer data)
{
	say(status_a, "count %d", ++bumps);
}

static void on_target(GtkButton *button, gpointer data)
{
	say(status_a, "target hit");
}

static void on_menu(GtkMenuItem *item, gpointer data)
{
	say(status_a, "menu %s", (const char *)data);
}

static void on_grab(GtkButton *button, gpointer window)
{
	say(status_b, "grabbed");
	gtk_window_present(GTK_WINDOW(window));
}

static gboolean on_pad_press(GtkWidget *pad, GdkEventButton *event, gpointer data)
{
	pad_x = (int)event->x;
	pad_y = (int)event->y;
	say(status_a, "pad down %d,%d", pad_x, pad_y);
	return TRUE;
}

static gboolean on_pad_release(GtkWidget *pad, GdkEventButton *event, gpointer data)
{
	say(status_a, "pad drag %d,%d to %d,%d", pad_x, pad_y, (int)event->x, (int)event->y);
	return TRUE;
}

static gboolean on_paint(GtkWidget *area, cairo_t *cairo, gpointer colour)
{
	const double *rgb = colour;
	cairo_set_source_rgb(cairo, rgb[0], rgb[1], rgb[2]);
	cairo_paint(cairo);
	return FALSE;
}

static GtkWidget *area(int width, int height, const double *colour, const char *name)
{
	GtkWidget *widget = gtk_drawing_area_new();
	gtk_widget_set_size_request(widget, width, height);
	g_signal_connect(widget, "draw", G_CALLBACK(on_paint), (gpointer)colour);
	atk_object_set_name(gtk_widget_get_accessible(widget), name);
	return widget;
}

static void add_item(GtkWidget *menu, const char *label)
{
	GtkWidget *item = gtk_menu_item_new_with_label(label);
	g_signal_connect(item, "activate", G_CALLBACK(on_menu), (gpointer)label);
	gtk_menu_shell_append(GTK_MENU_SHELL(menu), item);
}

static GtkWidget *menu_bar(void)
{
	GtkWidget *bar = gtk_menu_bar_new();
	GtkWidget *file = gtk_menu_item_new_with_label("File");
	GtkWidget *edit = gtk_menu_item_new_with_label("Edit");
	GtkWidget *file_menu = gtk_menu_new();
	GtkWidget *edit_menu = gtk_menu_new();
	add_item(file_menu, "Mark");
	add_item(file_menu, "Twin");
	add_item(file_menu, "Twin");
	add_item(edit_menu, "Clear");
	gtk_menu_item_set_submenu(GTK_MENU_ITEM(file), file_menu);
	gtk_menu_item_set_submenu(GTK_MENU_ITEM(edit), edit_menu);
	gtk_menu_shell_append(GTK_MENU_SHELL(bar), file);
	gtk_menu_shell_append(GTK_MENU_SHELL(bar), edit);
	return bar;
}

static GtkWidget *named_entry(const char *name, gboolean secret)
{
	GtkWidget *entry = gtk_entry_new();
	atk_object_set_name(gtk_widget_get_accessible(entry), name);
	if (secret) {
		gtk_entry_set_visibility(GTK_ENTRY(entry), FALSE);
		gtk_entry_set_text(GTK_ENTRY(entry), "hunter2-not-a-real-secret");
	}
	return entry;
}

static GtkWidget *window_a(void)
{
	static const double magenta[] = {1.0, 0.0, 1.0}, grey[] = {0.85, 0.85, 0.85};
	GtkWidget *window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
	GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
	GtkWidget *bump = gtk_button_new_with_label("Bump");
	GtkWidget *target = gtk_button_new_with_label(repair_check ? "Delete" : "Target");
	GtkWidget *field = named_entry("Field", FALSE);
	GtkWidget *pad = area(240, 120, grey, "Pad");
	GtkWidget *scroller = gtk_scrolled_window_new(NULL, NULL);
	GtkWidget *view = gtk_text_view_new();
	GString *lines = g_string_new(NULL);
	int line;

	gtk_window_set_title(GTK_WINDOW(window), "Numaru Test A");
	gtk_window_set_default_size(GTK_WINDOW(window), 420, 640);
	status_a = gtk_label_new("idle");
	g_signal_connect(bump, "clicked", G_CALLBACK(on_bump), NULL);
	g_signal_connect(target, "clicked", G_CALLBACK(on_target), NULL);
	gtk_widget_add_events(pad, GDK_BUTTON_PRESS_MASK | GDK_BUTTON_RELEASE_MASK);
	g_signal_connect(pad, "button-press-event", G_CALLBACK(on_pad_press), NULL);
	g_signal_connect(pad, "button-release-event", G_CALLBACK(on_pad_release), NULL);
	for (line = 1; line <= 300; line++)
		g_string_append_printf(lines, "line %d\n", line);
	gtk_text_buffer_set_text(gtk_text_view_get_buffer(GTK_TEXT_VIEW(view)), lines->str, -1);
	g_string_free(lines, TRUE);
	atk_object_set_name(gtk_widget_get_accessible(view), "Story");
	gtk_widget_set_size_request(scroller, -1, 140);
	gtk_container_add(GTK_CONTAINER(scroller), view);

	gtk_box_pack_start(GTK_BOX(box), menu_bar(), FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), status_a, FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), bump, FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), target, FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), gtk_check_button_new_with_label("Flag"), FALSE, FALSE, 0);
	if (repair_check)
		g_signal_connect(field, "changed", G_CALLBACK(switch_focus), view);
	gtk_box_pack_start(GTK_BOX(box), field, FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), named_entry("Secret", TRUE), FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), pad, FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), scroller, TRUE, TRUE, 0);
	gtk_box_pack_start(GTK_BOX(box), area(60, 24, magenta, "Marker A"), FALSE, FALSE, 0);
	gtk_container_add(GTK_CONTAINER(window), box);
	g_signal_connect(window, "destroy", G_CALLBACK(gtk_main_quit), NULL);
	return window;
}

static GtkWidget *window_b(void)
{
	static const double green[] = {0.0, 1.0, 0.0};
	GtkWidget *window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
	GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
	GtkWidget *grab = gtk_button_new_with_label("Grab");

	gtk_window_set_title(GTK_WINDOW(window), "Numaru Test B");
	gtk_window_set_default_size(GTK_WINDOW(window), 320, 260);
	status_b = gtk_label_new("quiet");
	g_signal_connect(grab, "clicked", G_CALLBACK(on_grab), window);
	gtk_box_pack_start(GTK_BOX(box), status_b, FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), named_entry("Other", FALSE), FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), gtk_button_new_with_label("Dead"), FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), grab, FALSE, FALSE, 0);
	gtk_box_pack_start(GTK_BOX(box), area(60, 120, green, "Marker B"), TRUE, TRUE, 0);
	gtk_container_add(GTK_CONTAINER(window), box);
	return window;
}

int main(int argc, char **argv)
{
	int ax = 40, ay = 40, bx = 560, by = 60, with_b = 1, index;
	GtkWidget *a, *b;

	gtk_init(&argc, &argv);
	for (index = 1; index < argc; index++) {
		if (!strcmp(argv[index], "--a") && index + 1 < argc)
			sscanf(argv[++index], "%d,%d", &ax, &ay);
		else if (!strcmp(argv[index], "--b") && index + 1 < argc)
			sscanf(argv[++index], "%d,%d", &bx, &by);
		else if (!strcmp(argv[index], "--no-b"))
			with_b = 0;
		else if (!strcmp(argv[index], "--repair-check"))
			repair_check = 1;
	}
	if (with_b) {
		b = window_b();
		gtk_window_move(GTK_WINDOW(b), bx, by);
		gtk_widget_show_all(b);
	}
	a = window_a();
	gtk_window_move(GTK_WINDOW(a), ax, ay);
	gtk_widget_show_all(a);
	gtk_main();
	return 0;
}
